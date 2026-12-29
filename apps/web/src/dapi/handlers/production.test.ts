/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";

const compare = vi.hoisted(() => ({ duration: 4 }));
vi.mock("@/engine/capture", () => ({ createCapture: async () => ({ dispose() {} }) }));
vi.mock("@/projects/fs", () => ({ createProjectFS: () => ({ file: async () => new Blob() }) }));
vi.mock("@orbital/encoder", () => ({ encodePng: vi.fn(), hashPngBytes: vi.fn(), createImageEncoder: async () => ({ durationInFrames: compare.duration, bounds: { width: 160, height: 90 }, resize: () => ({ width: 160, height: 90, scale: 1 }), dispose() {} }) }));
vi.mock("../lib/scene", () => ({ requireScene: () => ({}) }));
vi.mock("./check", () => ({ checkScene: () => ({ issues: [] }) }));
vi.mock("../lib/production-frame", () => ({}));

import { productionCompare, productionFrames } from "./production";

import type { ToolContext } from "../handler";

const ctx = { signal: new AbortController().signal, requireSession: () => ({ world: {}, project: { dir: () => "/p" } }) } as unknown as ToolContext;
const frames = (extra: object) => productionFrames({ scene: "s", frames: [], track: null, subjects: [], height: 90, ...extra }, ctx);

describe("film capture ranges", () => {
  it("refuses frames and tracks outside the workarea before listing any", async () => {
    for (const extra of [{ frames: [4] }, { frames: [-1] }, { track: { from: 0, to: 5 } }, { track: { from: -1, to: 2 } }, { track: { from: 0, to: 2 ** 40 } }]) {
      await expect(frames(extra)).rejects.toThrow(/outside the 4-frame workarea/);
    }
  });

  it("refuses shots whose offsets do not follow each other", async () => {
    const shot = (offset: number) => ({ shot: `s${offset}`, scene: "s", start: 0, end: 4, offset });
    for (const shots of [[shot(0), shot(2)], [shot(0), shot(8)], [shot(4), shot(0)]]) {
      await expect(productionCompare({ path: "/film.mp4", shots, height: 90 }, ctx)).rejects.toThrow(/follows the shot before/);
    }
  });
});
