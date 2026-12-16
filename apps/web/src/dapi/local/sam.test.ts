/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, expect, it, vi } from "vitest";
import { LOCAL_MODELS } from "@diffusionstudio/dapi";
import { sam } from "./sam";

import type { ToolContext } from "../handler";
import type { LocalRun } from "./model";

const { ready, load } = vi.hoisted(() => ({
  ready: vi.fn<() => { id: string; phase: string } | null>(),
  load: vi.fn(async (request: { onStart?: () => void }) => {
    request.onStart?.();
    throw new Error("Model fixture should never run");
  }),
}));
vi.mock("@diffusionstudio/runtime", () => ({ FrameRate: {}, getLibrary: vi.fn(), getVideoTrack: vi.fn(), formatTimecode: vi.fn() }));
vi.mock("@/lib/tauri-desktop", () => ({ isTauriDesktop: () => true }));
vi.mock("@/engine/object-mask/store", () => ({ objectMaskModelLoad: ready }));
vi.mock("@/engine/object-mask/tracking", () => ({ segmentFootage: load }));
vi.mock("@/engine/object-mask/commit", () => ({}));
vi.mock("../lib/assets", () => ({
  resolveAsset: async () => ({ duration: 10, frameRate: 30 }),
  requireAssetType: () => {},
}));
vi.mock("@diffusionstudio/sam2", () => ({ cachedSam2Models: async () => new Set(["tiny"]) }));

const ctx = { session: () => null } as ToolContext;
const parsed = (extra: Record<string, unknown> = {}) => LOCAL_MODELS["sam-2.1"].parse({
  model: "sam-2.1", video: { path: "assets/video.mp4" }, size: "tiny",
  time: 0, points: [{ x: .5, y: .5 }], ...extra,
});

beforeEach(() => {
  ready.mockReset();
  load.mockClear();
});

it("bounds tracking and permits estimates without loading a model", async () => {
  ready.mockReturnValue(null);
  await expect(sam.prepare(parsed(), ctx)).rejects.toMatchObject({ code: "invalid-input" });
  await expect(sam.prepare(parsed({ end: 2 }), ctx)).rejects.toMatchObject({ code: "unsupported" });
  await expect(sam.prepare(parsed({ end: 2, estimate: true }), ctx)).resolves.toMatchObject({
    etaSeconds: 15, details: { frames: 60 }, inline: false,
  });
  expect(load).not.toHaveBeenCalled();
});

it("rechecks model readiness when tracking leaves the shared queue", async () => {
  ready.mockReturnValue({ id: "tiny", phase: "ready" });
  const plan = await sam.prepare(parsed({ end: 2 }), ctx);
  ready.mockReturnValue({ id: "small", phase: "ready" });
  const run: LocalRun = { signal: new AbortController().signal, start: vi.fn(), report: vi.fn() };
  await expect(plan.run(run)).rejects.toMatchObject({ code: "unsupported" });
  expect(run.start).not.toHaveBeenCalled();
});
