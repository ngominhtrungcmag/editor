/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { gridOf, type FrameCache } from './frame-cache';

/**
 * A renderer-wide budget for decoded preview atlases.
 *
 * FrameCache uses an RGBA canvas, so pixels are a useful common denominator
 * for both video and image-sequence caches. The value is deliberately shared
 * by all buffers in a renderer. A per-clip budget still allows one large clip
 * to consume roughly 100 MiB while preventing several clips from multiplying
 * that cost without bound.
 */
const CACHE_PIXEL_BUDGET = 768 * 432 * 81 * 2;

/**
 * A cache used this recently belongs to a clip on screen. Evicting it only
 * makes that clip decode again and evict the next one, so it is left alone.
 */
const IN_USE_MS = 1000;

/** Fewest tiles that still leave a decode window worth reading ahead into. */
const MIN_TILES = 16;

type Entry = {
	cache: FrameCache;
	evict: () => void;
	lastUsed: number;
	/** Tiles the cache asks for when nothing else is competing for the budget. */
	wanted: number;
	/** Pixels promised to a cache whose first frame has not landed yet. */
	reserved: number;
};

const entries = new Map<FrameCache, Entry>();

const inUse = (entry: Entry) => performance.now() - entry.lastUsed < IN_USE_MS;

/**
 * Sizes a cache that holds nothing yet to what the clips on screen leave free.
 * shortcut: past two or three clips each one still gets MIN_TILES, so the
 * budget is exceeded by ~60 MB per 720p clip; shrink the tiles if that hurts.
 */
function reserve(own: Entry): void {
	const { config } = own.cache;
	// A clip still waiting for its first frame keeps the share it was given.
	if (own.cache.allocatedPixels > 0 || inUse(own)) return;

	let free = CACHE_PIXEL_BUDGET;
	for (const entry of entries.values()) {
		if (entry !== own && inUse(entry)) free -= entry.cache.allocatedPixels || entry.reserved;
	}

	let count = own.wanted;
	while (count > MIN_TILES && gridOf(count).cells * config.pixels > free) count--;
	config.count = count;
	own.reserved = gridOf(count).cells * config.pixels;
}

function allocatedPixels(): number {
	let total = 0;
	for (const entry of entries.values()) total += entry.cache.allocatedPixels;
	return total;
}

function enforceBudget(): void {
	while (allocatedPixels() > CACHE_PIXEL_BUDGET) {
		let oldest: Entry | undefined;
		for (const entry of entries.values()) {
			if (entry.cache.allocatedPixels === 0 || inUse(entry)) continue;
			if (!oldest || entry.lastUsed < oldest.lastUsed) oldest = entry;
		}
		if (!oldest) return;
		const before = allocatedPixels();
		oldest.evict();
		// An eviction callback is owned by the decoder. If it fails to release
		// backing storage, stop rather than spinning forever on every insert.
		if (allocatedPixels() >= before) return;
	}
}

export type MediaCacheLease = {
	/** Marks the cache as used; call before planning a decode window, which reads `config.count`. */
	touch(): void;
	enforce(): void;
	release(): void;
};

/** Register a cache and return its lifecycle handle. */
export function registerMediaCache(cache: FrameCache, evict: () => void): MediaCacheLease {
	const entry: Entry = { cache, evict, lastUsed: -Infinity, wanted: cache.config.count, reserved: 0 };
	entries.set(cache, entry);

	return {
		touch() {
			reserve(entry);
			entry.lastUsed = performance.now();
		},
		enforce() {
			// Only called after an insert, so the caller is in use by definition.
			entry.lastUsed = performance.now();
			enforceBudget();
		},
		release() {
			entries.delete(cache);
		},
	};
}
