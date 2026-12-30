/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from "vitest";
import { MemoryPressure } from "./memory-pressure";

const GiB = 1024 ** 3;
const normal = { total: 24 * GiB, available: 8 * GiB, orbital: 2 * GiB, osPressure: false };

it("waits for consecutive high samples, and clears only after sustained recovery", () => {
  const pressure = new MemoryPressure();
  const high = { ...normal, orbital: 10 * GiB };
  expect(pressure.update(high)).toBeNull();
  expect(pressure.update(normal)).toBeNull();
  expect(pressure.update(high)).toBeNull();
  expect(pressure.update(high)).toBe("orbital");
  expect(pressure.update({ ...normal, orbital: 9 * GiB })).toBe("orbital");
  expect(pressure.update(normal)).toBe("orbital");
  expect(pressure.update(normal)).toBeNull();
});

it("uses the OS pressure signal even when Electron's working sets are small", () => {
  const pressure = new MemoryPressure();
  const high = { ...normal, osPressure: true };
  expect(pressure.update(high)).toBeNull();
  expect(pressure.update(high)).toBe("system");
});

it("does not mistake a low raw free count for pressure when the OS says it is normal", () => {
  const pressure = new MemoryPressure();
  const sample = { ...normal, available: 0.1 * GiB };
  expect(pressure.update(sample)).toBeNull();
  expect(pressure.update(sample)).toBeNull();
  expect(pressure.update({ ...sample, osPressure: null })).toBeNull();
  expect(pressure.update({ ...sample, osPressure: null })).toBe("system");
});
