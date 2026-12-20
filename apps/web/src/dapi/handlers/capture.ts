/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createImageEncoder, decodePng } from "@orbital/encoder";
import { TIME_FPS } from "@orbital/jsx";
import { FrameRate, secondsToFrameIndex } from "@orbital/runtime";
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

export const capture: ToolHandler<"capture"> = async ({ id, times, separate, perSheet }, ctx) => {
  const { world, project } = ctx.requireSession();
  const scene = requireScene(world, id, "capture");

  // Positions arrive in seconds and the encoder samples frame numbers;
  // none given means the export's first frame (the workarea's start).
  const fps = world.get(FrameRate)?.value ?? TIME_FPS;
  const shots = times && times.length > 0 ? times.map((t) => secondsToFrameIndex(t, fps)) : [0];

  // The project re-rendered into a world of its own, reduced to this scene:
  // the same arrangement an export runs against, and the encoder's to draw.
  const target = await createCapture(world, scene, { dir: project.dir() });
  try {
    const encoder = await createImageEncoder(target.world, { frames: shots, resolution: 720 });
    if (separate) return captureResult(await encoder.render()).data;

    // Sheets render at their cell size instead of the flat 720p: with a few
    // frames that is sharper than a standalone capture, never coarser. A
    // scene is drawn, not decoded, so a small one is worth rendering past
    // its own size; beyond SHEET_CAPTURE_HEIGHT that only costs tokens.
    const aspect = encoder.bounds.width / encoder.bounds.height;
    const height = Math.max(encoder.bounds.height, SHEET_CAPTURE_HEIGHT);
    const sheets = new SheetCollector(shots.length, { width: height * aspect, height }, perSheet);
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
        const { data } = captureResult(await encoder.render());
        for (const [index, { timecode, png }] of data.entries()) {
          await sheets.add(index, { at: shots[index]!, timecode, image: await decodePng(png) });
        }
      }
      return sheets.result();
    } finally {
      sheets.dispose();
    }
  } finally {
    target.dispose();
  }
};
