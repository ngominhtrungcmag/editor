/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewCachePixelBudget, registerMediaCache, setPreviewCacheResources } from "./cache-budget";
import { gridOf } from "./frame-cache";

type FakeCache = { allocatedPixels: number; config: { pixels: number; count: number } };

function fakeCache(pixels: number): FakeCache {
  return { allocatedPixels: pixels, config: { pixels: 1280 * 720, count: 30 } };
}

describe("renderer media cache budget", () => {
  const leases: Array<{ release(): void }> = [];

  beforeEach(() => { vi.useFakeTimers(); setPreviewCacheResources(null, false); });

  afterEach(() => {
    vi.useRealTimers();
    for (const lease of leases.splice(0)) lease.release();
    setPreviewCacheResources(null, false);
  });

  it('scales atlas capacity with known RAM and reduces it on pressure', () => {
    const GiB = 1024 ** 3;
    const small = previewCachePixelBudget(4 * GiB, false);
    const large = previewCachePixelBudget(24 * GiB, false);
    expect(small).toBeLessThan(previewCachePixelBudget(null, false));
    expect(large).toBeGreaterThan(previewCachePixelBudget(null, false));
    expect(previewCachePixelBudget(24 * GiB, true)).toBeLessThan(large);
    expect(previewCachePixelBudget(128 * GiB, false)).toBe(large);
  });

  it('reclaims atlases when pressure starts and resizes the next decode window without changing tile quality', () => {
    setPreviewCacheResources(24 * 1024 ** 3, false);
    const cache = fakeCache(0);
    const evict = vi.fn(() => { cache.allocatedPixels = 0; });
    const lease = registerMediaCache(cache as never, evict);
    leases.push(lease);
    lease.touch();
    cache.allocatedPixels = gridOf(cache.config.count).cells * cache.config.pixels;
    lease.enforce();

    setPreviewCacheResources(24 * 1024 ** 3, true);

    expect(evict).toHaveBeenCalledOnce();
    lease.touch();
    expect(cache.config.count).toBeLessThan(30);
    expect(cache.config.pixels).toBe(1280 * 720);
    lease.release();
    setPreviewCacheResources(24 * 1024 ** 3, false);
    const next = fakeCache(0);
    const nextLease = registerMediaCache(next as never, vi.fn());
    leases.push(nextLease);
    nextLease.touch();
    expect(next.config.count).toBe(30);
  });

  it('invalidates a large reservation before its first frame arrives', () => {
    const cache = fakeCache(0);
    const evict = vi.fn();
    const lease = registerMediaCache(cache as never, evict);
    leases.push(lease);
    lease.touch();
    expect(cache.config.count).toBe(30);

    setPreviewCacheResources(null, true);

    expect(evict).toHaveBeenCalledOnce();
    lease.touch();
    expect(cache.config.count).toBe(16);
  });

  it('divides a single application atlas target across live renderer windows', () => {
    const ram = 24 * 1024 ** 3;
    for (const pressured of [false, true]) {
      const available = previewCachePixelBudget(ram, pressured, 1);
      expect(previewCachePixelBudget(ram, pressured, 3) * 3).toBeLessThanOrEqual(available);
      expect(previewCachePixelBudget(ram, pressured, 3) * 3).toBeGreaterThan(available - 3);
    }
  });

  it('reclaims for a smaller window share, without a second eviction on refresh or recovery', () => {
    const ram = 24 * 1024 ** 3;
    setPreviewCacheResources(ram, false, 1);
    const cache = fakeCache(0);
    const evict = vi.fn(() => { cache.allocatedPixels = 0; });
    const lease = registerMediaCache(cache as never, evict);
    leases.push(lease);
    lease.touch();
    cache.allocatedPixels = gridOf(cache.config.count).cells * cache.config.pixels;
    lease.enforce();

    setPreviewCacheResources(ram, false, 4);
    expect(evict).toHaveBeenCalledOnce();
    lease.touch();
    const smaller = cache.config.count;
    expect(smaller).toBeLessThan(30);
    cache.allocatedPixels = gridOf(smaller).cells * cache.config.pixels;
    lease.enforce();
    setPreviewCacheResources(ram, false, 4);
    setPreviewCacheResources(ram, false, 1);
    lease.touch();
    expect(evict).toHaveBeenCalledOnce();
    expect(cache.config.count).toBe(smaller);
  });

  it('reserves the other active minima while three atlases refill after a window opens', () => {
    const ram = 24 * 1024 ** 3;
    setPreviewCacheResources(ram, false, 1);
    const clips = Array.from({ length: 3 }, () => {
      const cache = fakeCache(0);
      const evict = vi.fn(() => { cache.allocatedPixels = 0; });
      const lease = registerMediaCache(cache as never, evict);
      leases.push(lease);
      return { cache, lease, evict };
    });
    const refill = ({ cache, lease }: typeof clips[number]) => {
      lease.touch();
      cache.allocatedPixels = gridOf(cache.config.count).cells * cache.config.pixels;
      lease.enforce();
    };
    clips.forEach(refill);
    setPreviewCacheResources(ram, false, 2);
    // Slow decoders may not have reached their first output before the usual
    // recently-used window ends. Their refill reservations must remain counted.
    vi.advanceTimersByTime(1100);
    clips.forEach(refill);
    expect(clips.reduce((sum, { cache }) => sum + cache.allocatedPixels * 4, 0)).toBeLessThanOrEqual(192 * 1024 ** 2);
    expect(clips.every(({ cache }) => cache.config.count >= 16 && cache.config.pixels === 1280 * 720)).toBe(true);
    setPreviewCacheResources(ram, false, 2);
    clips.forEach(refill);
    expect(clips.every(({ evict }) => evict.mock.calls.length <= 1)).toBe(true);
  });

  it('makes room for a newly active clip, with a soft limit when the floors alone exceed the share', () => {
    const ram = 24 * 1024 ** 3;
    setPreviewCacheResources(ram, false, 2);
    const clips = Array.from({ length: 4 }, () => {
      const cache = fakeCache(0);
      const evict = vi.fn(() => { cache.allocatedPixels = 0; });
      const lease = registerMediaCache(cache as never, evict);
      leases.push(lease);
      return { cache, lease, evict };
    });
    const refill = ({ cache, lease }: typeof clips[number]) => {
      lease.touch();
      cache.allocatedPixels = gridOf(cache.config.count).cells * cache.config.pixels;
      lease.enforce();
    };
    clips.slice(0, 3).forEach(refill);
    clips.slice(0, 3).forEach(refill);
    expect(clips.reduce((sum, { cache }) => sum + cache.allocatedPixels * 4, 0)).toBeLessThanOrEqual(192 * 1024 ** 2);

    clips.forEach(refill);
    clips.forEach(refill);
    expect(clips.map(({ cache }) => cache.config.count)).toEqual([16, 16, 16, 16]);
    expect(clips.reduce((sum, { cache }) => sum + cache.allocatedPixels * 4, 0)).toBe(225 * 1024 ** 2);
    const evictions = clips.map(({ evict }) => evict.mock.calls.length);
    clips.forEach(refill);
    expect(clips.map(({ evict }) => evict.mock.calls.length)).toEqual(evictions);
  });

  it('keeps a displayed paused frame in the active group when lowering the share', () => {
    const ram = 24 * 1024 ** 3;
    setPreviewCacheResources(ram, false, 1);
    const cache = fakeCache(0);
    const evict = vi.fn(() => { cache.allocatedPixels = 0; });
    const lease = registerMediaCache(cache as never, evict);
    leases.push(lease);
    lease.touch();
    cache.allocatedPixels = gridOf(cache.config.count).cells * cache.config.pixels;
    lease.enforce();
    vi.advanceTimersByTime(2500);
    lease.present();
    setPreviewCacheResources(ram, false, 4);
    expect(evict).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("evicts an idle cache, not the one being filled, to get below the limit", () => {
    const first = fakeCache(40_000_000);
    const second = fakeCache(40_000_000);
    const evictFirst = vi.fn(() => { first.allocatedPixels = 0; });
    const evictSecond = vi.fn(() => { second.allocatedPixels = 0; });
    const firstLease = registerMediaCache(first as never, evictFirst);
    leases.push(firstLease);
    leases.push(registerMediaCache(second as never, evictSecond));

    firstLease.enforce();

    expect(evictSecond).toHaveBeenCalledOnce();
    expect(evictFirst).not.toHaveBeenCalled();
  });

  it("uses touch order when choosing between caches", () => {
    const first = fakeCache(40_000_000);
    const second = fakeCache(40_000_000);
    const evictFirst = vi.fn(() => { first.allocatedPixels = 0; });
    const evictSecond = vi.fn(() => { second.allocatedPixels = 0; });
    const firstLease = registerMediaCache(first as never, evictFirst);
    const secondLease = registerMediaCache(second as never, evictSecond);
    leases.push(firstLease, secondLease);

    const third = fakeCache(0);
    const thirdLease = registerMediaCache(third as never, vi.fn());
    leases.push(thirdLease);

    secondLease.touch();
    vi.advanceTimersByTime(10);
    firstLease.touch();
    vi.advanceTimersByTime(5000);
    thirdLease.enforce();

    expect(evictSecond).toHaveBeenCalledOnce();
    expect(evictFirst).not.toHaveBeenCalled();
  });

  it("lets clips on screen together keep their caches, in smaller ones", () => {
    const evict = vi.fn();
    const clips = [0, 1, 2].map(() => {
      const cache = fakeCache(0);
      const lease = registerMediaCache(cache as never, () => { evict(); cache.allocatedPixels = 0; });
      leases.push(lease);
      return { cache, lease };
    });

    // All three plan their window before the first frame of any of them lands.
    for (const { lease } of clips) lease.touch();
    for (let frame = 0; frame < 300; frame++) {
      for (const { cache, lease } of clips) {
        lease.touch();
        cache.allocatedPixels = gridOf(cache.config.count).cells * cache.config.pixels;
        lease.enforce();
      }
      vi.advanceTimersByTime(33);
    }

    expect(evict).not.toHaveBeenCalled();
    expect(clips.map(({ cache }) => cache.config.count)).toEqual([30, 25, 16]);
  });

	it("removes a released cache from future budget enforcement", () => {
		const released = fakeCache(40_000_000);
		const active = fakeCache(40_000_000);
		const evictReleased = vi.fn(() => { released.allocatedPixels = 0; });
		const evictActive = vi.fn(() => { active.allocatedPixels = 0; });
		const releasedLease = registerMediaCache(released as never, evictReleased);
		const activeLease = registerMediaCache(active as never, evictActive);
		releasedLease.release();
		leases.push(activeLease);

		activeLease.enforce();

		expect(evictReleased).not.toHaveBeenCalled();
		expect(evictActive).not.toHaveBeenCalled();
	});

	it("does not spin when an eviction callback cannot release storage", () => {
		const cache = fakeCache(80_000_000);
		const lease = registerMediaCache(cache as never, vi.fn());
		leases.push(lease);

		expect(() => lease.enforce()).not.toThrow();
	});
});
