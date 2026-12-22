/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { DAPI_WIRE } from "@orbital/dapi";
import { afterEach, expect, it, vi } from "vitest";
import { RendererCalls } from "./renderer-calls";

import type { RendererHost } from "./renderer-calls";

const ipc = vi.hoisted(() => new Map<string, (event: unknown, message: unknown) => void>());
vi.mock("electron", () => ({ ipcMain: { on: (channel: string, run: (event: unknown, message: unknown) => void) => ipc.set(channel, run) } }));

afterEach(() => vi.useRealTimers());

function start() {
  const send = vi.fn();
  const window = {
    isDestroyed: () => false,
    on: () => {},
    webContents: { send, on: () => {}, isCrashed: () => false, isLoading: () => false },
  };
  const calls = new RendererCalls({ acquire: () => ({ window, fresh: false }), lastProject: () => null } as unknown as RendererHost);
  calls.start();
  return { calls, send };
}

it("reports a capture timeout even when the renderer acknowledges the cancel first", async () => {
  vi.useFakeTimers();
  const { calls, send } = start();
  const failed = calls.call("capture", {}, new AbortController().signal).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(0);
  const { id } = send.mock.calls[0]![1] as { id: string };
  ipc.get(DAPI_WIRE.PROGRESS)!({}, { id, phase: "warmup" });
  await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
  expect(send).toHaveBeenLastCalledWith(DAPI_WIRE.CANCEL, { id });
  ipc.get(DAPI_WIRE.REPLY)!({}, { id, ok: false, error: { code: "canceled", message: "Capture canceled" } });
  expect(await failed).toMatchObject({ code: "capture-timeout", details: { phase: "warmup" } });
});

it("keeps the error details the renderer sent", async () => {
  const { calls, send } = start();
  const failed = calls.call("capture", {}, new AbortController().signal).catch((error: unknown) => error);
  await vi.waitFor(() => expect(send).toHaveBeenCalled());
  const { id } = send.mock.calls[0]![1] as { id: string };
  ipc.get(DAPI_WIRE.REPLY)!({}, { id, ok: false, error: { code: "capture-failed", message: "no", details: { failedFrame: 3 } } });
  expect(await failed).toMatchObject({ code: "capture-failed", details: { failedFrame: 3 } });
});
