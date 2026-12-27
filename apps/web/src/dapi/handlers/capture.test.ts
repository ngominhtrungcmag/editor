/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TIME_FPS } from "@orbital/jsx";
import { planSheet } from "@orbital/encoder";
import { capture as handler } from "./capture";

import type { TimecodedImage, ToolArgs } from "@orbital/dapi";
import type { ToolContext } from "../handler";

/** Without `check`, a capture is its images alone. */
const capture = (args: ToolArgs<"capture">, ctx: ToolContext) => handler(args, ctx) as Promise<TimecodedImage[]>;

const { createImageEncoder, decodePng, encodePng, createCapture } = vi.hoisted(() => {
  vi.stubGlobal("DOMMatrix", class {});
  return {
    createImageEncoder: vi.fn(),
    decodePng: vi.fn(),
    encodePng: vi.fn(),
    createCapture: vi.fn(),
  };
});
vi.mock("@orbital/encoder", async (importOriginal) => ({
  ...await importOriginal<typeof import("@orbital/encoder")>(),
  createImageEncoder,
  decodePng,
  encodePng,
}));
vi.mock("@orbital/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@orbital/runtime")>();
  return {
    FrameRate: actual.FrameRate,
    Source: actual.Source,
    Workarea: actual.Workarea,
    secondsToFrameIndex: actual.secondsToFrameIndex,
    stampTimestampLabel: (ctx: { fillText(label: string): void }, _height: number, label: string) => ctx.fillText(label),
  };
});
vi.mock("@/engine/capture", () => ({ createCapture }));
vi.mock("./check", () => ({ check: async ({ id }: { id: string }) => ({ stats: {}, issues: [{ message: id }] }) }));
vi.mock("../lib/scene", () => ({ requireScene: () => ({}) }));

class Bitmap {
  constructor(readonly frame: number) {}
  close = vi.fn();
}

const encoded: Array<{ width: number; height: number; frames: number[]; labels: string[] }> = [];
class Canvas {
  private frames: number[] = [];
  private labels: string[] = [];

  constructor(readonly width: number, readonly height: number) {}

  getContext() {
    return {
      fillRect: () => {},
      drawImage: (image: Bitmap) => this.frames.push(image.frame),
      save: () => {},
      translate: () => {},
      strokeText: () => {},
      fillText: (label: string) => this.labels.push(label),
      restore: () => {},
    };
  }

  convertToBlob = async () => {
    encoded.push({ width: this.width, height: this.height, frames: this.frames, labels: this.labels });
    return new Blob([Uint8Array.of(encoded.length)]);
  };
}

const dispose = vi.fn();
const snapshot = vi.fn();
const resize = vi.fn();
const render = vi.fn();
const renderFrames = vi.fn();
const bitmaps: Bitmap[] = [];
function bitmap(frame: number) {
  const image = new Bitmap(frame);
  bitmaps.push(image);
  return image;
}

const worldStub = { get: () => undefined, query: () => ({ length: 0 }) };
const ctx = {
  requireSession: () => ({ world: worldStub, project: { dir: () => "/project" } }),
} as unknown as ToolContext;
const times = [6, 0, 3, 0, 3, 2].map((frame) => frame / TIME_FPS);

beforeEach(() => {
  vi.resetAllMocks();
  encoded.length = 0;
  bitmaps.length = 0;
  vi.stubGlobal("OffscreenCanvas", Canvas);
  vi.stubGlobal("ImageBitmap", Bitmap);
  vi.stubGlobal("createImageBitmap", snapshot);
  snapshot.mockImplementation(async ({ frame }) => bitmap(frame));
  decodePng.mockImplementation(async (png: Uint8Array) => bitmap(png[0]!));
  encodePng.mockImplementation(async (canvas: { frame: number }) => Uint8Array.of(canvas.frame));
  createCapture.mockResolvedValue({ world: {}, dispose });
  resize.mockReturnValue({ width: 640, height: 360 });
  render.mockResolvedValue({
    type: "success",
    data: [6, 0, 3, 0, 3, 2].map((frame) => ({ png: Uint8Array.of(frame), timecode: `${frame}f` })),
  });
  renderFrames.mockImplementation(async (sink) => {
    const canvas = { frame: 0 };
    for (const frame of [0, 2, 3, 6]) {
      canvas.frame = frame;
      await sink(frame, canvas, `${frame}f`);
    }
    return { type: "success" };
  });
  createImageEncoder.mockResolvedValue({
    bounds: { width: 1920, height: 1080 }, resize, render, renderFrames,
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("capture contact sheets", () => {
  it("places unsorted and repeated frames in request order across sheets with the planned size and labels", async () => {
    const result = await capture({ id: "scene", times, perSheet: 4 }, ctx);
    const { width, height, cellHeight } = planSheet(3, { width: 1920, height: 1080 });
    expect(resize).toHaveBeenCalledWith(cellHeight);
    expect(renderFrames).toHaveBeenCalledOnce();
    expect(render).not.toHaveBeenCalled();
    expect(decodePng).not.toHaveBeenCalled();
    // The second sheet encodes first, but the result follows request order.
    expect(encoded).toEqual([
      { width, height, frames: [0, 3, 2], labels: ["0f", "3f", "2f"] },
      { width, height, frames: [6, 0, 3], labels: ["6f", "0f", "3f"] },
    ]);
    expect(result).toEqual([
      { timecode: "0f-6f", png: Uint8Array.of(2) },
      { timecode: "0f-3f", png: Uint8Array.of(1) },
    ]);
    expect(bitmaps).toHaveLength(6);
    for (const image of bitmaps) expect(image.close).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("returns the scene's check with the images when asked", async () => {
    const result = await handler({ id: "scene", times, separate: true, check: true }, ctx);
    expect(result).toMatchObject({ images: { length: 6 }, check: { issues: [{ message: "scene" }] } });
  });

  it("uses standalone PNGs for separate captures", async () => {
    const result = await capture({ id: "scene", times, separate: true }, ctx);
    expect(result.map(({ png }) => png[0])).toEqual([6, 0, 3, 0, 3, 2]);
    expect(createImageEncoder).toHaveBeenCalledWith({}, expect.objectContaining({ frames: [6, 0, 3, 0, 3, 2], resolution: 720, readinessTimeoutMs: expect.any(Number) }));
    expect(resize).not.toHaveBeenCalled();
    expect(renderFrames).not.toHaveBeenCalled();
    expect(encoded).toHaveLength(0);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("splits high-node captures into bounded batches while preserving request order", async () => {
    createCapture.mockResolvedValueOnce({
      world: { get: () => undefined, query: () => ({ length: 90_000 }) },
      dispose,
    });
    await capture({ id: "scene", times: [0, 1, 2, 3, 4, 5].map((frame) => frame / TIME_FPS), separate: true }, ctx);
    expect(renderFrames).toHaveBeenCalledTimes(3);
    expect(renderFrames.mock.calls[0]![1]).toEqual([0, 1]);
    expect(renderFrames.mock.calls[1]![1]).toEqual([2, 3]);
    expect(renderFrames.mock.calls[2]![1]).toEqual([4, 5]);
  });

  it("uses the high-node boundary and preserves duplicate frame requests", async () => {
    createCapture.mockResolvedValueOnce({
      world: { get: () => undefined, query: () => ({ length: 60_000 }) },
      dispose,
    });
    renderFrames.mockImplementation(async (sink, frames: number[]) => {
      const canvas = { frame: 0 };
      for (const frame of [...new Set(frames)].sort((a, b) => a - b)) {
        canvas.frame = frame;
        await sink(frame, canvas, `${frame}f`);
      }
      return { type: "success" };
    });

    const result = await capture({ id: "scene", times: [2, 0, 2, 1].map((frame) => frame / TIME_FPS), separate: true }, ctx);

    expect(renderFrames.mock.calls.map(([, frames]) => frames)).toEqual([[2, 0], [1]]);
    expect(result.map(({ png }) => png[0])).toEqual([2, 0, 2, 1]);
  });

  it("reports the failed batch with a smaller-capture remediation", async () => {
    createCapture.mockResolvedValueOnce({
      world: { get: () => undefined, query: () => ({ length: 90_000 }) },
      dispose,
    });
    renderFrames.mockImplementationOnce(async () => ({ type: "error", error: new Error("renderer pressure") }));
    await expect(capture({ id: "scene", times: [0, 1, 2, 3, 4, 5].map((frame) => frame / TIME_FPS), separate: true }, ctx))
      .rejects.toThrow("Capture failed for positions [0f, 1f]");
  });

  it("passes an explicit fast capture resolution to the encoder", async () => {
    await capture({ id: "scene", times, separate: true, resolution: 360 }, ctx);
    expect(createImageEncoder).toHaveBeenCalledWith({}, expect.objectContaining({ frames: [6, 0, 3, 0, 3, 2], resolution: 360, readinessTimeoutMs: expect.any(Number) }));
  });

  it("samples representative positions across the workarea when requested", async () => {
    createCapture.mockResolvedValueOnce({
      node: { get: () => ({ start: 0, end: 120 }) },
      world: { get: () => undefined },
      dispose,
    });
    await capture({ id: "scene", sampleCount: 3, separate: true }, ctx);
    expect(createImageEncoder).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ frames: [0, 60, 120], resolution: 720, readinessTimeoutMs: expect.any(Number) }));
  });

  it("samples the composition duration when the capture node has no Workarea", async () => {
    createCapture.mockResolvedValueOnce({
      node: { get: () => undefined },
      world: { get: () => undefined },
      composition: { durationInFrames: 240 },
      dispose,
    });
    await capture({ id: "scene", sampleCount: 3, separate: true }, ctx);
    expect(createImageEncoder).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ frames: [0, 120, 240] }));
  });

  it("uses PNGs when the snapshot budget would be exceeded", async () => {
    resize.mockReturnValue({ width: 4096, height: 1024 });
    const result = await capture({ id: "scene", times, perSheet: 4 }, ctx);
    expect(result.map(({ timecode }) => timecode)).toEqual(["0f-6f", "0f-3f"]);
    expect(encoded.map(({ frames }) => frames)).toEqual([[0, 3, 2], [6, 0, 3]]);
    expect(render).not.toHaveBeenCalled();
    expect(renderFrames).toHaveBeenCalledOnce();
    expect(snapshot).not.toHaveBeenCalled();
    expect(decodePng).toHaveBeenCalledTimes(6);
    for (const image of bitmaps) expect(image.close).toHaveBeenCalledOnce();
  });

  it("closes pending snapshots and disposes the render target after a snapshot failure", async () => {
    const failure = new Error("snapshot failed");
    snapshot.mockImplementationOnce(async () => bitmap(0)).mockRejectedValueOnce(failure);
    await expect(capture({ id: "scene", times, perSheet: 4 }, ctx)).rejects.toThrow(failure);
    expect(bitmaps).toHaveLength(1);
    expect(bitmaps[0]!.close).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("closes both composed and pending snapshots after a sheet encode fails", async () => {
    const failure = new Error("sheet encode failed");
    class FailingCanvas extends Canvas {
      override convertToBlob = async () => { throw failure; };
    }
    vi.stubGlobal("OffscreenCanvas", FailingCanvas);
    await expect(capture({ id: "scene", times, perSheet: 4 }, ctx)).rejects.toThrow(failure);
    expect(bitmaps).toHaveLength(5);
    for (const image of bitmaps) expect(image.close).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("uses the world FrameRate instead of hardcoded 30 FPS when mapping capture times", async () => {
    const ctx60 = {
      requireSession: () => ({
        world: { get: () => ({ value: 60 }) },
        project: { dir: () => "/project" },
      }),
    } as unknown as ToolContext;

    render.mockResolvedValueOnce({
      type: "success",
      data: [30, 90].map((frame) => ({ png: Uint8Array.of(frame), timecode: `${frame}f` })),
    });

    const result = await capture({ id: "scene", times: [0.5, 1.5], separate: true }, ctx60);
    expect(createImageEncoder).toHaveBeenCalledWith({}, expect.objectContaining({ frames: [30, 90], resolution: 720, readinessTimeoutMs: expect.any(Number) }));
    expect(result.map(({ png }) => png[0])).toEqual([30, 90]);
  });
});
