/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { FrameCache } from './frame-cache';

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

type Entry = {
	cache: FrameCache;
	evict: () => void;
	lastUsed: number;
};

const entries = new Map<FrameCache, Entry>();
let clock = 0;

function allocatedPixels(): number {
	let total = 0;
	for (const entry of entries.values()) total += entry.cache.allocatedPixels;
	return total;
}

function enforceBudget(): void {
	while (allocatedPixels() > CACHE_PIXEL_BUDGET) {
		let oldest: Entry | undefined;
		for (const entry of entries.values()) {
			if (entry.cache.allocatedPixels === 0) continue;
			if (!oldest || entry.lastUsed < oldest.lastUsed) oldest = entry;
		}
		if (!oldest) return;
		const before = allocatedPixels();
		oldest.evict();
		oldest.lastUsed = ++clock;
		// An eviction callback is owned by the decoder. If it fails to release
		// backing storage, stop rather than spinning forever on every insert.
		if (allocatedPixels() >= before) return;
	}
}

export type MediaCacheLease = {
	touch(): void;
	enforce(): void;
	release(): void;
};

/** Register a cache and return its lifecycle handle. */
export function registerMediaCache(cache: FrameCache, evict: () => void): MediaCacheLease {
	const entry: Entry = { cache, evict, lastUsed: ++clock };
	entries.set(cache, entry);

	return {
		touch() {
			entry.lastUsed = ++clock;
		},
		enforce: enforceBudget,
		release() {
			entries.delete(cache);
		},
	};
}
