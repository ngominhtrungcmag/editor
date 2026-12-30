/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { EventEmitter } from "node:events";
import { DAPI_WIRE } from "@orbital/dapi";
import { afterEach, expect, it, vi } from "vitest";
import { RendererCalls } from "./renderer-calls";

import type { RendererHost } from "./renderer-calls";

const ipc = vi.hoisted(() => new Map<string, (event: unknown, message: unknown) => void>());
vi.mock("electron", () => ({ ipcMain: { on: (channel: string, run: (event: unknown, message: unknown) => void) => ipc.set(channel, run) } }));

afterEach(() => {
  vi.useRealTimers();
  settleWindow.mockClear();
});

function fakeWindow() {
  const events = new EventEmitter();
  const contents = new EventEmitter();
  const send = vi.fn();
  const webContents = Object.assign(contents, { send, isCrashed: () => false });
  return { send, window: Object.assign(events, { isDestroyed: () => false, webContents }) };
}

const settleWindow = vi.fn();
const keepWindow = vi.fn(() => () => {});

const pageReady = (window: { webContents: unknown }) => ipc.get(DAPI_WIRE.READY)!({ sender: window.webContents }, null);

/** A window per project in `dirs`, the last the current one; one without a project when there are none. */
function start(...dirs: string[]) {
  const windows = (dirs.length ? dirs : [null]).map((dir) => ({ dir, ...fakeWindow() }));
  const open = windows.filter(({ dir }) => dir !== null);
  const calls = new RendererCalls({
    acquire: () => ({ window: windows.at(-1)!.window, fresh: false }),
    openWindow: (dir: string) => {
      const added = { dir, ...fakeWindow() };
      windows.push(added);
      open.push(added);
      queueMicrotask(() => pageReady(added.window));
      return added.window;
    },
    settleWindow,
    hold: keepWindow,
    canReopen: (dir: string) => dir === "/parked",
    openProjects: () => open,
    windowOf: (path: string) => open.find(({ dir }) => dir === path)?.window ?? null,
    lastProject: () => null,
  } as unknown as RendererHost);
  calls.start();
  for (const { window } of windows) pageReady(window);
  return { calls, send: windows[0]!.send, windows };
}

const signal = () => new AbortController().signal;
const reply = (send: ReturnType<typeof vi.fn>, data: unknown) =>
  ipc.get(DAPI_WIRE.REPLY)!({}, { id: (send.mock.calls.at(-1)![1] as { id: string }).id, ok: true, data });

it("runs a call in the window of the session's project, and refuses to guess between several", async () => {
  const { calls, windows: [a, b] } = start("/a", "/b");
  const result = calls.call("check", {}, signal(), "/a");
  await vi.waitFor(() => expect(a!.send).toHaveBeenCalled());
  expect(b!.send).not.toHaveBeenCalled();
  reply(a!.send, "from a");
  expect(await result).toBe("from a");

  await expect(calls.call("check", {}, signal())).rejects.toMatchObject({ code: "ambiguous" });
  await expect(calls.call("check", {}, signal(), "/closed")).rejects.toMatchObject({ code: "no-project" });
});

it("never runs a session's call in the one other project that is open", async () => {
  const { calls, windows: [b] } = start("/b");
  await expect(calls.call("check", {}, signal(), "/a")).rejects.toMatchObject({ code: "no-project" });
  expect(b!.send).not.toHaveBeenCalled();
});

it("reopens a parked project in its own window before running queued calls there", async () => {
  const { calls, windows, send } = start("/a");
  const first = calls.call("check", {}, signal(), "/parked");
  const second = calls.call("check", {}, signal(), "/parked");
  await vi.waitFor(() => expect(windows[1]?.send).toHaveBeenCalledTimes(1));
  const parked = windows[1]!;
  expect(parked.send.mock.calls[0]?.[1]).toMatchObject({ tool: "open", args: { dir: "/parked", existing: true } });
  reply(parked.send, { dir: "/parked" });
  await vi.waitFor(() => expect(parked.send).toHaveBeenCalledTimes(2));
  reply(parked.send, "first");
  await vi.waitFor(() => expect(parked.send).toHaveBeenCalledTimes(3));
  reply(parked.send, "second");
  await expect(Promise.all([first, second])).resolves.toEqual(["first", "second"]);
  expect(windows).toHaveLength(2);
  expect(send).not.toHaveBeenCalled();
});

it("refuses a waiting call when its window moves to another project", async () => {
  const { calls, windows: [a] } = start("/a");
  const first = calls.call("check", {}, signal(), "/a");
  const second = calls.call("check", {}, signal(), "/a");
  await vi.waitFor(() => expect(a!.send).toHaveBeenCalledTimes(1));
  a!.dir = "/b";
  reply(a!.send, "done");
  expect(await first).toBe("done");
  await expect(second).rejects.toMatchObject({ code: "no-project" });
  expect(a!.send).toHaveBeenCalledTimes(1);
});

it("delivers a paid result to the window of its project", async () => {
  const { calls, windows: [a, b] } = start("/a", "/b");
  void calls.call("byok_import", { projectDir: "/a" }, signal());
  await vi.waitFor(() => expect(a!.send).toHaveBeenCalled());
  expect(b!.send).not.toHaveBeenCalled();
});

it("fails only the calls of the window that crashed, and does not queue one window behind another", async () => {
  const { calls, windows: [a, b] } = start("/a", "/b");
  const failed = calls.call("check", {}, signal(), "/a").catch((error: unknown) => error);
  const kept = calls.call("check", {}, signal(), "/b");
  await vi.waitFor(() => expect(b!.send).toHaveBeenCalled());
  a!.window.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
  expect(await failed).toMatchObject({ code: "renderer-crashed" });
  reply(b!.send, "from b");
  expect(await kept).toBe("from b");
});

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

it("fails waiting calls when the page reloads, not when it moves between projects", async () => {
  const { calls, windows: [a] } = start("/a");
  const call = calls.call("open", { dir: "/a" }, signal());
  await vi.waitFor(() => expect(a!.send).toHaveBeenCalled());
  const { webContents } = a!.window;
  webContents.emit("did-start-loading");
  webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  webContents.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
  webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  await expect(call).rejects.toThrow("reloaded");

  // Nothing is sent to the new page until it says it is listening.
  const next = calls.call("open", { dir: "/a" }, signal());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(a!.send).toHaveBeenCalledTimes(1);
  pageReady(a!.window);
  await vi.waitFor(() => expect(a!.send).toHaveBeenCalledTimes(2));
  webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  reply(a!.send, "opened");
  expect(await next).toBe("opened");
});

it("opens another project in a window of its own, and ends that window when it cannot", async () => {
  const { calls, windows } = start("/a");
  const opened = calls.call("open", { dir: "/b" }, signal());
  await vi.waitFor(() => expect(windows[1]?.send).toHaveBeenCalled());
  reply(windows[1]!.send, { dir: "/b" });
  expect(await opened).toEqual({ dir: "/b" });
  expect(settleWindow).toHaveBeenLastCalledWith(windows[1]!.window, true);
  expect(windows[0]!.send).not.toHaveBeenCalled();

  const failed = calls.call("open", { dir: "/bad" }, signal());
  await vi.waitFor(() => expect(windows[2]?.send).toHaveBeenCalled());
  const { id } = windows[2]!.send.mock.calls[0]![1] as { id: string };
  ipc.get(DAPI_WIRE.REPLY)!({}, { id, ok: false, error: { message: "no such project" } });
  await expect(failed).rejects.toThrow("no such project");
  expect(settleWindow).toHaveBeenLastCalledWith(windows[2]!.window, false);
});

it("opens a project in the window that has none", async () => {
  const { calls, windows, send } = start();
  const opened = calls.call("open", { dir: "/b" }, signal());
  await vi.waitFor(() => expect(send).toHaveBeenCalled());
  reply(send, { dir: "/b" });
  await opened;
  expect(windows).toHaveLength(1);
  expect(settleWindow).not.toHaveBeenCalled();
});
