/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, expect, it, vi } from "vitest";
import { waveformAsset } from "@diffusionstudio/runtime";

import type { ToolContext } from "../handler";

const { get, loadWaveformKernels, importBridge } = vi.hoisted(() => ({
  get: vi.fn(),
  loadWaveformKernels: vi.fn(),
  importBridge: vi.fn(),
}));
const asset = { type: "AUDIO" };
const silences = [{ start: 1, end: 2 }];
const result = { png: Uint8Array.of(1), silences };
const expectedOptions = { start: 1, end: 3, scale: 2 };
const args = { path: "a.mp3", ...expectedOptions };

vi.mock("@/init", () => ({ store: { get } }));
vi.mock("@diffusionstudio/rust-bridge/editor", () => {
  importBridge();
  return { loadWaveformKernels };
});
vi.mock("@diffusionstudio/runtime", () => ({ waveformAsset: vi.fn() }));
vi.mock("../lib/assets", () => ({ resolveAsset: async () => asset }));

let waveform: typeof import("./waveform").waveform;
const run = () => waveform(args, {} as ToolContext);

beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  vi.mocked(waveformAsset).mockResolvedValue({ dataUrl: "data:image/png;base64,AQ==", silences });
  ({ waveform } = await import("./waveform"));
});

it.each([Uint8Array, Float64Array])("forwards %s reducers only for an explicit true flag and coalesces concurrent calls", async (PeakArray) => {
  get.mockReturnValue("true");
  await expect(run()).resolves.toEqual(result);
  expect(importBridge).not.toHaveBeenCalled();
  expect(waveformAsset).toHaveBeenLastCalledWith(asset, expectedOptions);

  const scan = () => new Uint32Array();
  const reduce = () => new PeakArray();
  get.mockReturnValue(true);
  loadWaveformKernels.mockResolvedValue({ scanSilence: scan, reducePeaks: reduce });
  await expect(Promise.all([run(), run()])).resolves.toEqual([result, result]);
  expect(get).toHaveBeenLastCalledWith("experimental.rust.waveform");
  expect(loadWaveformKernels).toHaveBeenCalledTimes(1);
  expect(waveformAsset).toHaveBeenLastCalledWith(asset, { ...expectedOptions, scanSilence: scan, reducePeaks: reduce });

  get.mockReturnValue(false);
  await expect(run()).resolves.toEqual(result);
  expect(waveformAsset).toHaveBeenLastCalledWith(asset, expectedOptions);
});

it("keeps the silence scanner when older bindings lack peak reduction", async () => {
  get.mockReturnValue(true);
  const scanSilence = () => new Uint32Array();
  loadWaveformKernels.mockResolvedValue({ scanSilence, reducePeaks: undefined });
  await expect(run()).resolves.toEqual(result);
  expect(waveformAsset).toHaveBeenLastCalledWith(asset, { ...expectedOptions, scanSilence, reducePeaks: undefined });
});

it("falls back after loader failure and does not retry", async () => {
  get.mockReturnValue(true);
  loadWaveformKernels.mockRejectedValue(new Error("broken loader"));
  await expect(run()).resolves.toEqual(result);
  await expect(run()).resolves.toEqual(result);
  expect(loadWaveformKernels).toHaveBeenCalledTimes(1);
  expect(waveformAsset).toHaveBeenLastCalledWith(asset, expectedOptions);
});
