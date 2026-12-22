/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from "vitest";
import { createEncoder } from "@orbital/encoder";
import { createCapture } from "@/engine/capture";

import { cancelRender, renderOverlay, renderScene } from "./render";

import type { Engine } from "@/engine";
import type { Capture } from "@/engine/capture";
import type { RenderSceneOptions } from "./render";

vi.mock("@orbital/encoder", () => ({ createEncoder: vi.fn() }));
vi.mock("@orbital/runtime", () => ({ Computed: {}, FrameRate: {}, Workarea: {} }));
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
