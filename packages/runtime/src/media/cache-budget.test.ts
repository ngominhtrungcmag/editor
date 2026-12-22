/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { registerMediaCache } from "./cache-budget";

type FakeCache = { allocatedPixels: number };

function fakeCache(pixels: number): FakeCache {
  return { allocatedPixels: pixels };
}

describe("renderer media cache budget", () => {
  const leases: Array<{ release(): void }> = [];

  afterEach(() => {
    for (const lease of leases.splice(0)) lease.release();
  });

  it("evicts the least recently used cache until the shared budget is below the limit", () => {
    const first = fakeCache(40_000_000);
    const second = fakeCache(40_000_000);
    const evictFirst = vi.fn(() => { first.allocatedPixels = 0; });
    const evictSecond = vi.fn(() => { second.allocatedPixels = 0; });
    const firstLease = registerMediaCache(first as never, evictFirst);
    leases.push(firstLease);
    leases.push(registerMediaCache(second as never, evictSecond));

    firstLease.enforce();

    expect(evictFirst).toHaveBeenCalledOnce();
    expect(evictSecond).not.toHaveBeenCalled();
  });

  it("uses touch order when choosing between caches", () => {
    const first = fakeCache(40_000_000);
    const second = fakeCache(40_000_000);
    const evictFirst = vi.fn(() => { first.allocatedPixels = 0; });
    const evictSecond = vi.fn(() => { second.allocatedPixels = 0; });
    const firstLease = registerMediaCache(first as never, evictFirst);
    const secondLease = registerMediaCache(second as never, evictSecond);
    leases.push(firstLease, secondLease);

    firstLease.touch();
    secondLease.enforce();

    expect(evictSecond).toHaveBeenCalledOnce();
    expect(evictFirst).not.toHaveBeenCalled();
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
