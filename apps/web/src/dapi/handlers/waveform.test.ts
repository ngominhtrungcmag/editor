/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, expect, it, vi } from "vitest";
import { waveformAsset } from "@orbital/runtime";

import type { ToolContext } from "../handler";

const asset = { type: "AUDIO" };
const silences = [{ start: 1, end: 2 }];
const result = { png: Uint8Array.of(1), silences };
const options = { start: 1, end: 3, scale: 2 };
const args = { path: "a.mp3", ...options };

vi.mock("@orbital/runtime", () => ({ waveformAsset: vi.fn() }));
vi.mock("../lib/assets", () => ({ resolveAsset: async () => asset }));

let waveform: typeof import("./waveform").waveform;
const run = () => waveform(args, {} as ToolContext);

beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  vi.mocked(waveformAsset).mockResolvedValue({ dataUrl: "data:image/png;base64,AQ==", silences });
  ({ waveform } = await import("./waveform"));
});

it("forwards the requested window and scale to the runtime", async () => {
  await expect(run()).resolves.toEqual(result);
  expect(waveformAsset).toHaveBeenCalledWith(asset, options);
});

it("returns the encoded PNG bytes and silence ranges", async () => {
  await expect(run()).resolves.toEqual(result);
});
