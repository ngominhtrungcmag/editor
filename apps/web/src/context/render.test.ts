/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from "vitest";
import { createWorld } from "koota";
import { createEncoder } from "@orbital/encoder";
import { FrameRate, MotionBlur, Workarea } from "@orbital/runtime";
import { createCapture } from "@/engine/capture";

import { cancelRender, renderOverlay, renderScene } from "./render";

import type { Engine } from "@/engine";
import type { Capture } from "@/engine/capture";
import type { RenderSceneOptions } from "./render";

vi.mock("@orbital/encoder", () => ({ createEncoder: vi.fn() }));
vi.mock("@orbital/runtime", async () => {
  const { trait } = await import("koota");
  return { Computed: {}, FrameRate: trait({ value: 30 }), MotionBlur: trait({ samples: 1, stride: 1 }), Workarea: trait({ start: 0, end: 0 }) };
});
vi.mock("@/engine/capture", () => ({ createCapture: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.stubGlobal("APP_VERSION", "test");

it("cancels while capture is pending and releases the renderer for the next export", async () => {
  const pending = Promise.withResolvers<Capture>();
  const dispose = vi.fn();
  const capture = { dispose } as unknown as Capture;
  vi.mocked(createCapture).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(capture);
  vi.mocked(createEncoder).mockResolvedValueOnce({
    cancel: vi.fn(),
    render: async () => ({ type: "success", data: undefined }),
  });

  const engine = { world: { get: vi.fn() }, stop: vi.fn(), start: vi.fn() } as unknown as Engine;
  const options = { scene: { get: vi.fn() }, source: "ui", target: {} } as unknown as RenderSceneOptions;
  const first = renderScene(engine, options);
  expect(renderOverlay()).not.toBeNull();
  await vi.waitFor(() => expect(createCapture).toHaveBeenCalled());
  cancelRender();
  pending.resolve(capture);
  await expect(first).resolves.toEqual({ type: "canceled" });
  expect(createEncoder).not.toHaveBeenCalled();
  expect(renderOverlay()).toBeNull();

  await expect(renderScene(engine, options)).resolves.toMatchObject({ type: "success" });
  expect(dispose).toHaveBeenCalledTimes(2);
  expect(engine.start).toHaveBeenCalledTimes(2);
  expect(renderOverlay()).toBeNull();
});

it.each([
  { name: "the whole scene at the project's rate", fps: 30, range: [0, 600], expected: { start: 0, end: 600 } },
  { name: "the whole scene at a lower rate", fps: 24, range: [0, 600], expected: { start: 0, end: 480 } },
  { name: "a part of the scene at a higher rate", fps: 60, range: [30, 90], expected: { start: 60, end: 180 } },
  { name: "the last frame alone", fps: 15, range: [599, 600], expected: { start: 299, end: 300 } },
  { name: "the first frame alone", fps: 10, range: [0, 1], expected: { start: 0, end: 1 } },
  // On a whole output frame (13 of 24 fps), not on the nearest world frame.
  { name: "a part of the scene with motion blur", fps: 24 * 16, stride: 16, range: [16, 90], expected: { start: 13 * 16, end: 72 * 16 } },
])("hands the encoder $name", async ({ fps, stride, range, expected }) => {
  // A world that has never seen a Workarea, as when no scene declares one.
  const world = createWorld(FrameRate);
  world.set(FrameRate, { value: fps });
  if (stride) world.add(MotionBlur({ samples: stride / 2, stride }));
  const node = world.spawn();
  vi.mocked(createCapture).mockResolvedValueOnce({ world, node, dispose: vi.fn() } as unknown as Capture);
  vi.mocked(createEncoder).mockResolvedValueOnce({
    cancel: vi.fn(),
    render: async () => ({ type: "success", data: undefined }),
  });

  const engine = {
    world: { get: (trait: unknown) => (trait === FrameRate ? { value: 30 } : undefined) },
    stop: vi.fn(),
    start: vi.fn(),
  } as unknown as Engine;
  const scene = { get: vi.fn() };
  const options = { scene, source: "agent", target: {}, startFrame: range[0], endFrame: range[1] };
  try {
    await renderScene(engine, options as unknown as RenderSceneOptions);
    expect(node.get(Workarea)).toEqual(expected);
  } finally {
    world.destroy();
  }
});

it("waits for another window's export, and can be canceled while waiting", async () => {
  vi.mocked(createCapture).mockClear();
  // The rest of the app: a queue of one, as the browser keeps it.
  const other = Promise.withResolvers<void>();
  const request = vi.fn((_name: string, { signal }: { signal: AbortSignal }, run: () => unknown) =>
    new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
      void other.promise.then(() => signal.aborted || resolve(run()));
    }));
  vi.stubGlobal("navigator", { locks: { request } });
  try {
    const engine = { world: { get: vi.fn() }, stop: vi.fn(), start: vi.fn() } as unknown as Engine;
    const options = { scene: { get: vi.fn() }, source: "ui", target: {} } as unknown as RenderSceneOptions;
    const canceled = renderScene(engine, options);
    expect(renderOverlay()).toMatchObject({ waiting: true });
    cancelRender();
    await expect(canceled).resolves.toEqual({ type: "canceled" });
    expect(renderOverlay()).toBeNull();

    vi.mocked(createCapture).mockResolvedValueOnce({ dispose: vi.fn() } as unknown as Capture);
    vi.mocked(createEncoder).mockResolvedValueOnce({ cancel: vi.fn(), render: async () => ({ type: "success", data: undefined }) });
    const queued = renderScene(engine, options);
    await Promise.resolve();
    expect(engine.stop).not.toHaveBeenCalled();
    other.resolve();
    await expect(queued).resolves.toMatchObject({ type: "success" });
    expect(engine.stop).toHaveBeenCalledOnce();
    expect(renderOverlay()).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    vi.stubGlobal("APP_VERSION", "test");
  }
});
