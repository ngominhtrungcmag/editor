/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { TIME_FPS } from "@orbital/jsx";
import { FrameRate, Source, Workarea, secondsToFrameIndex } from "@orbital/runtime";
import { DapiError } from "@orbital/dapi";
import { createCapture } from "@/engine/capture";
import { check } from "./check";
import { requireScene } from "../lib/scene";
import { SheetCollector } from "../lib/sheets";

import type { TimecodedImage, ToolArgs } from "@orbital/dapi";
import type { ToolContext, ToolHandler } from "../handler";

// Small scenes can render up to this height before applying the sheet layout.
const SHEET_CAPTURE_HEIGHT = 1080;
const SHEET_SNAPSHOT_BUDGET = 64 * 1024 * 1024;
const HIGH_NODE_CAPTURE_THRESHOLD = 50_000;
const HIGH_NODE_CAPTURE_BATCH_SIZE = 2;
const CAPTURE_READINESS_TIMEOUT_MS = 30_000;

function nodeCount(world: unknown): number {
  if (!world || typeof (world as { query?: unknown }).query !== "function" || !Source) return 0;
  try {
    return ((world as { query(trait: unknown): { length: number } }).query(Source)).length;
  } catch {
    return 0;
  }
}

function captureBatches(shots: number[], highNodeScene: boolean): number[][] {
  if (!highNodeScene || shots.length <= HIGH_NODE_CAPTURE_BATCH_SIZE) return [shots];
  // A frame fills every slot that asked for it, so it must render in one batch only.
  const frames = [...new Set(shots)];
  const batches: number[][] = [];
  for (let index = 0; index < frames.length; index += HIGH_NODE_CAPTURE_BATCH_SIZE) {
    batches.push(frames.slice(index, index + HIGH_NODE_CAPTURE_BATCH_SIZE));
  }
  return batches;
}

function captureFailure(error: Error, frames: number[], requestedFrames: number[], completedFrames: number[], startedAt: number, nodeCountValue: number): DapiError {
  const positions = frames.map((frame) => `${frame}f`).join(", ");
  const message = error.message.toLowerCase();
  const code = message.includes("timeout") || message.includes("timed out")
    ? "capture-timeout"
    : message.includes("renderer") || message.includes("gpu") || message.includes("crash")
      ? "renderer-crashed"
      : "capture-failed";
  return new DapiError(
    code,
    `Capture failed for positions [${positions}]. Retry with fewer positions or resolution 360/540.`,
    {
      cause: error,
      details: {
        phase: "frame",
        requestedFrames,
        completedFrames,
        failedFrame: frames[0],
        nodeCount: nodeCountValue,
        elapsedMs: Math.round(performance.now() - startedAt),
        retryable: code !== "renderer-crashed",
        suggestion: "Retry with fewer positions or resolution 360/540.",
      },
    },
  );
}

function captureResult<T extends { type: "success" }>(
  result: T | { type: "canceled" } | { type: "error"; error: Error },
): T {
  if (result.type === "canceled") throw new DapiError("canceled", "Capture canceled");
  if (result.type === "error") throw result.error;
  return result;
}

export const capture: ToolHandler<"capture"> = async (args, ctx) => {
  const images = await render(args, ctx);
  return args.check ? { images, check: await check({ id: args.id }, ctx) } : images;
};

async function render({ id, times, sampleCount, separate, perSheet, resolution, format, quality }: ToolArgs<"capture">, ctx: ToolContext): Promise<TimecodedImage[]> {
  const reportPhase = ctx.reportPhase ?? (() => {});
  const { world, project } = ctx.requireSession();
  const scene = requireScene(world, id, "capture");

  // Positions arrive in seconds and the encoder samples frame numbers;
  // none given means the export's first frame (the workarea's start).
  const fps = world.get(FrameRate)?.value ?? TIME_FPS;
  // Capture is an explicit, comparatively rare command. Keep the encoder and
  // PNG decoder out of the dashboard/editor startup graph.
  const { createImageEncoder, decodeImage, decodePng, encodeImage, encodePng, hashPngBytes } = await import("@orbital/encoder");

  // The project re-rendered into a world of its own, reduced to this scene:
  // the same arrangement an export runs against, and the encoder's to draw.
  reportPhase("compile");
  const target = await createCapture(world, scene, { dir: project.dir() });
  reportPhase("mount");
  const captureResolution = resolution ?? 720;
  const startedAt = performance.now();
  let encoder: Awaited<ReturnType<typeof createImageEncoder>> | undefined;
  try {
    if (ctx.signal?.aborted) throw new DapiError("canceled", "Capture canceled");
    // A count without explicit positions gives agents a cheap representative
    // contact sheet without first having to inspect the scene duration. Keep
    // the samples on frame boundaries and include both ends of the workarea.
    const workarea = target.node?.get(Workarea)
      ?? (typeof target.world.get === "function" ? target.world.get(Workarea) : undefined);
    const start = workarea?.start ?? 0;
    const end = workarea?.end ?? target.composition?.durationInFrames ?? 0;
    const shots = sampleCount !== undefined
      ? Array.from({ length: sampleCount }, (_, index) => Math.round(start + ((end - start) * index) / (sampleCount - 1)))
      : times && times.length > 0 ? times.map((t) => secondsToFrameIndex(t, fps)) : [0];
    encoder = await createImageEncoder(target.world, {
      frames: shots,
      resolution: captureResolution,
      readinessTimeoutMs: CAPTURE_READINESS_TIMEOUT_MS,
      signal: ctx.signal,
      onPhase: reportPhase,
      ...(format ? { format, quality } : {}),
    });
    const batches = captureBatches(shots, nodeCount(target.world) >= HIGH_NODE_CAPTURE_THRESHOLD);
    if (separate && batches.length === 1) return captureResult(await encoder.render()).data;

    if (separate) {
      const images = new Map<number, { png: Uint8Array; timecode: string; hash?: string; format?: "png" | "jpeg" | "webp" }>();
      const completedFrames: number[] = [];
      for (const batch of batches) {
        reportPhase("frame");
        const result = await encoder.renderFrames(async (frame, canvas, timecode) => {
          const output = format && format !== "png" ? await encodeImage(canvas, format, quality) : await encodePng(canvas);
          images.set(frame, {
            png: output,
            timecode,
            hash: hashPngBytes(output),
            ...(format && format !== "png" ? { format } : {}),
          });
        }, batch);
        if (result.type !== "success") {
          if (result.type === "canceled") throw new DapiError("canceled", "Capture canceled");
          throw captureFailure(result.error, batch, shots, completedFrames, startedAt, nodeCount(target.world));
        }
        completedFrames.push(...batch);
      }
      return shots.map((frame) => images.get(frame)!);
    }

    // Sheets render at their cell size instead of the flat 720p: with a few
    // frames that is sharper than a standalone capture, never coarser. A
    // scene is drawn, not decoded, so a small one is worth rendering past
    // its own size; beyond SHEET_CAPTURE_HEIGHT that only costs tokens.
    const aspect = encoder.bounds.width / encoder.bounds.height;
    // Preserve the historical 1080px sheet default, while allowing agents to
    // request a smaller review sheet when speed and transfer size matter more.
    const height = resolution === undefined
      ? Math.max(encoder.bounds.height, SHEET_CAPTURE_HEIGHT)
      : Math.min(encoder.bounds.height, captureResolution);
    const sheets = await SheetCollector.create(shots.length, { width: height * aspect, height }, perSheet);
    const size = encoder.resize(sheets.cellHeight);
    try {
      // With arbitrary request order, every sheet can be waiting on a later frame.
      if (size.width * size.height * 4 * shots.length <= SHEET_SNAPSHOT_BUDGET) {
        const slots = new Map<number, number[]>();
        for (const [index, frame] of shots.entries()) {
          const indexes = slots.get(frame);
          if (indexes) indexes.push(index);
          else slots.set(frame, [index]);
        }
        const completedFrames: number[] = [];
        for (const batch of batches) {
          reportPhase("sheet");
          const result = await encoder.renderFrames(async (frame, canvas, timecode) => {
            for (const index of slots.get(frame)!) {
              await sheets.add(index, { at: frame, timecode, image: await createImageBitmap(canvas) });
            }
          }, batch);
          if (result.type !== "success") {
            if (result.type === "canceled") throw new DapiError("canceled", "Capture canceled");
            throw captureFailure(result.error, batch, shots, completedFrames, startedAt, nodeCount(target.world));
          }
          completedFrames.push(...batch);
        }
      } else {
        // Keep the PNG and decoded bitmap for one frame only. Calling
        // `encoder.render()` here would retain every encoded PNG until the
        // contact sheets finished composing.
        const slots = new Map<number, number[]>();
        for (const [index, frame] of shots.entries()) {
          const indexes = slots.get(frame);
          if (indexes) indexes.push(index);
          else slots.set(frame, [index]);
        }
        const completedFrames: number[] = [];
        for (const batch of batches) {
          reportPhase("sheet");
          const result = await encoder.renderFrames(async (frame, canvas, timecode) => {
            const indexes = slots.get(frame) ?? [];
            if (indexes.length === 0) return;
            const png = format && format !== "png" ? await encodeImage(canvas, format, quality) : await encodePng(canvas);
            for (const index of indexes) {
              // Re-decode repeated requested frames so SheetCollector owns and
              // closes one bitmap per cell without sharing close state.
              await sheets.add(index, { at: frame, timecode, image: format && format !== "png" ? await decodeImage(png, format) : await decodePng(png) });
            }
          }, batch);
          if (result.type !== "success") {
            if (result.type === "canceled") throw new DapiError("canceled", "Capture canceled");
            throw captureFailure(result.error, batch, shots, completedFrames, startedAt, nodeCount(target.world));
          }
          completedFrames.push(...batch);
        }
      }
      return sheets.result();
    } finally {
      sheets.dispose();
    }
  } finally {
    reportPhase("dispose");
    encoder?.dispose?.();
    target.dispose();
  }
}
