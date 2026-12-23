/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMediaCache } from "./cache-budget";
import { gridOf } from "./frame-cache";

type FakeCache = { allocatedPixels: number; config: { pixels: number; count: number } };

function fakeCache(pixels: number): FakeCache {
  return { allocatedPixels: pixels, config: { pixels: 1280 * 720, count: 30 } };
}

describe("renderer media cache budget", () => {
  const leases: Array<{ release(): void }> = [];

  beforeEach(() => { vi.useFakeTimers(); });

  afterEach(() => {
    vi.useRealTimers();
    for (const lease of leases.splice(0)) lease.release();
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
