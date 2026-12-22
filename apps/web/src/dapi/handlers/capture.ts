/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { TIME_FPS } from "@orbital/jsx";
import { FrameRate, Workarea, secondsToFrameIndex } from "@orbital/runtime";
import { DapiError } from "@orbital/dapi";
import { createCapture } from "@/engine/capture";
import { requireScene } from "../lib/scene";
import { SheetCollector } from "../lib/sheets";

import type { ToolHandler } from "../handler";

// Small scenes can render up to this height before applying the sheet layout.
const SHEET_CAPTURE_HEIGHT = 1080;
const SHEET_SNAPSHOT_BUDGET = 64 * 1024 * 1024;

function captureResult<T extends { type: "success" }>(
  result: T | { type: "canceled" } | { type: "error"; error: Error },
): T {
  if (result.type === "canceled") throw new DapiError("canceled", "Capture canceled");
  if (result.type === "error") throw result.error;
  return result;
}

export const capture: ToolHandler<"capture"> = async ({ id, times, sampleCount, separate, perSheet, resolution, format, quality }, ctx) => {
  const { world, project } = ctx.requireSession();
  const scene = requireScene(world, id, "capture");

  // Positions arrive in seconds and the encoder samples frame numbers;
  // none given means the export's first frame (the workarea's start).
  const fps = world.get(FrameRate)?.value ?? TIME_FPS;
  // Capture is an explicit, comparatively rare command. Keep the encoder and
  // PNG decoder out of the dashboard/editor startup graph.
  const { createImageEncoder, decodeImage, decodePng, encodeImage, encodePng } = await import("@orbital/encoder");

  // The project re-rendered into a world of its own, reduced to this scene:
  // the same arrangement an export runs against, and the encoder's to draw.
  const target = await createCapture(world, scene, { dir: project.dir() });
  const captureResolution = resolution ?? 720;
  try {
    // A count without explicit positions gives agents a cheap representative
    // contact sheet without first having to inspect the scene duration. Keep
    // the samples on frame boundaries and include both ends of the workarea.
    const workarea = typeof target.world.get === "function" ? target.world.get(Workarea) : undefined;
    const end = workarea?.end ?? 0;
    const shots = sampleCount !== undefined
      ? Array.from({ length: sampleCount }, (_, index) => Math.round((end * index) / (sampleCount - 1)))
      : times && times.length > 0 ? times.map((t) => secondsToFrameIndex(t, fps)) : [0];
    const encoder = await createImageEncoder(target.world, { frames: shots, resolution: captureResolution, ...(format ? { format, quality } : {}) });
    if (separate) return captureResult(await encoder.render()).data;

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
        captureResult(await encoder.renderFrames(async (frame, canvas, timecode) => {
          for (const index of slots.get(frame)!) {
            await sheets.add(index, { at: frame, timecode, image: await createImageBitmap(canvas) });
          }
        }));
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
        captureResult(await encoder.renderFrames(async (frame, canvas, timecode) => {
          const indexes = slots.get(frame) ?? [];
          if (indexes.length === 0) return;
          const png = format && format !== "png" ? await encodeImage(canvas, format, quality) : await encodePng(canvas);
          for (const index of indexes) {
            // Re-decode repeated requested frames so SheetCollector owns and
            // closes one bitmap per cell without sharing close state.
            await sheets.add(index, { at: frame, timecode, image: format && format !== "png" ? await decodeImage(png, format) : await decodePng(png) });
          }
        }));
      }
      return sheets.result();
    } finally {
      sheets.dispose();
    }
  } finally {
    target.dispose();
  }
};
