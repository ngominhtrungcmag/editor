/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { gridOf, type FrameCache } from './frame-cache';

/**
 * A renderer-wide budget for decoded preview atlases.
 *
 * FrameCache uses an RGBA canvas, so pixels are a useful common denominator
 * for both video and image-sequence caches. The target is shared by all
 * buffers in a renderer. It is soft: each active clip keeps enough tiles
 * for read-ahead even when the sum of those minimums exceeds the target.
 */
const DEFAULT_PIXEL_BUDGET = 768 * 432 * 81 * 2;
const MiB = 1024 ** 2;
// Shorter windows leave too little read-ahead to cover decoding a long GOP.
const MIN_TILES = 16;
let pixelBudget = DEFAULT_PIXEL_BUDGET;
let underPressure = false;
let sharedAcrossWindows = false;

export function previewCachePixelBudget(totalBytes: number | null, pressured: boolean, windowCount = 1): number {
	// Atlas pixels cost four bytes. Keep most unified memory available for decode
	// surfaces, the compositor, other windows and applications.
	const normal = totalBytes !== null && Number.isFinite(totalBytes) && totalBytes > 0
		? Math.floor(Math.min(384 * MiB, Math.max(96 * MiB, totalBytes / 64)) / 4)
		: DEFAULT_PIXEL_BUDGET;
	return Math.floor(normal * (pressured ? 0.6 : 1) / Math.max(1, windowCount));
}

/**
 * A cache used this recently belongs to a clip on screen. Evicting it only
 * makes that clip decode again and evict the next one, so it is left alone.
 */
const IN_USE_MS = 1000;

type Entry = {
	cache: FrameCache;
	evict: (refill: boolean) => void;
	lastUsed: number;
	/** An unchanged playhead can still be drawing from this cache. */
	lastPresented: number;
	/** An active resize is committed for the upcoming refill, even if decoding takes over a second. */
	refilling: boolean;
	/** Tiles the cache asks for when nothing else is competing for the budget. */
	wanted: number;
	/** Pixels promised to a cache whose first frame has not landed yet. */
	reserved: number;
};

const entries = new Map<FrameCache, Entry>();

const inUse = (entry: Entry) => entry.refilling || performance.now() - Math.max(entry.lastUsed, entry.lastPresented) < IN_USE_MS;

function reclaim(entry: Entry): void {
	entry.evict(false);
	entry.refilling = false;
	entry.reserved = 0;
	entry.lastUsed = -Infinity;
	entry.lastPresented = -Infinity;
}

const floorCount = (entry: Entry) => Math.min(MIN_TILES, entry.wanted);
const pixelsFor = (entry: Entry, count: number) => gridOf(count).cells * entry.cache.config.pixels;

function countWithin(entry: Entry, count: number, pixels: number): number {
	while (count > floorCount(entry) && pixelsFor(entry, count) > pixels) count--;
	return count;
}

/**
 * Size new atlases to the space left by recently used caches and reservations.
 * Keep a small decode window even if many visible clips exhaust the soft budget.
 */
function reserve(own: Entry): void {
	let free = pixelBudget;
	for (const entry of entries.values()) {
		if (entry === own || !inUse(entry)) continue;
		free -= entry.cache.allocatedPixels || entry.reserved;
	}

	const count = underPressure ? floorCount(own) : countWithin(own, own.wanted, free);
	own.cache.config.count = count;
	own.reserved = pixelsFor(own, count);
	if (sharedAcrossWindows && own.reserved > free) rebalanceActive(own);
}

function allocatedPixels(): number {
	let total = 0;
	for (const entry of entries.values()) total += entry.cache.allocatedPixels;
	return total;
}

function enforceBudget(): void {
	let used = allocatedPixels();
	if (used <= pixelBudget) return;

	const candidates = [...entries.values()]
		.filter(entry => entry.cache.allocatedPixels > 0 && !inUse(entry))
		.sort((a, b) => a.lastUsed - b.lastUsed);
	for (const entry of candidates) {
		const before = entry.cache.allocatedPixels;
		reclaim(entry);
		used -= before - entry.cache.allocatedPixels;
		if (used <= pixelBudget) return;
	}
}

function rebalanceActive(newEntry?: Entry): void {
	const active = [...entries.values()].filter(inUse).sort((a, b) => b.lastUsed - a.lastUsed);
	// Reserve every active clip's minimum before assigning spare cells. Keep
	// the resulting reservations after eviction so earlier refills cannot
	// consume the share of a later clip. Positive capacity changes are lazy.
	let spare = pixelBudget - active.reduce((sum, entry) => sum + pixelsFor(entry, floorCount(entry)), 0);
	for (const entry of active) {
		const minimum = pixelsFor(entry, floorCount(entry));
		const current = entry.cache.config.count;
		const count = underPressure ? floorCount(entry) : countWithin(entry, current, minimum + spare);
		const reserved = pixelsFor(entry, count);
		spare -= reserved - minimum;
		if (count === current) continue;
		if (entry !== newEntry) {
			entry.refilling = true;
			entry.evict(true);
		}
		entry.cache.config.count = count;
		entry.reserved = reserved;
	}
}

/** Called at renderer startup and on a change in desktop resources. */
export function setPreviewCacheResources(totalBytes: number | null, pressured: boolean, windowCount = 1): void {
	const next = previewCachePixelBudget(totalBytes, pressured, windowCount);
	const shrinking = next < pixelBudget;
	pixelBudget = next;
	const pressureStarted = pressured && !underPressure;
	underPressure = pressured;
	sharedAcrossWindows = windowCount > 1;
	if (pressureStarted || shrinking) {
		rebalanceActive();
		enforceBudget();
	}
}

export type MediaCacheLease = {
	/** Marks the cache as used; call before planning a decode window, which reads `config.count`. */
	touch(): void;
	/** Keeps a displayed frame recently active without triggering a decode or a new allocation. */
	present(): void;
	enforce(): void;
	/** Drops the reservation when the decoder goes idle without producing a frame. */
	idle(): void;
	release(): void;
};

/** Register a cache and return its lifecycle handle. */
export function registerMediaCache(cache: FrameCache, evict: (refill: boolean) => void): MediaCacheLease {
	const entry: Entry = {
		cache, evict, lastUsed: -Infinity, lastPresented: -Infinity,
		refilling: false, wanted: cache.config.count, reserved: 0,
	};
	entries.set(cache, entry);

	return {
		touch() {
			const shouldReserve = cache.allocatedPixels === 0 && (!entry.reserved || !inUse(entry));
			entry.lastUsed = performance.now();
			if (shouldReserve) reserve(entry);
		},
		present() {
			if (cache.allocatedPixels > 0) entry.lastPresented = performance.now();
		},
		enforce() {
			// Only called after an insert, so the caller is in use by definition.
			entry.refilling = false;
			entry.lastUsed = performance.now();
			enforceBudget();
		},
		idle() {
			entry.refilling = false;
			entry.reserved = 0;
			entry.lastUsed = -Infinity;
			entry.lastPresented = -Infinity;
		},
		release() {
			entries.delete(cache);
		},
	};
}
