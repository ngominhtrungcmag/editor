/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const updater = new EventEmitter();
const showMessageBox = vi.fn(async () => ({ response: 1 }));
const app = Object.assign(new EventEmitter(), { name: "Orbital", isReady: () => true, focus: vi.fn(), quit: vi.fn() });
const handlers = new Map<string, (data?: unknown, event?: unknown) => void>();
const emit = vi.fn();

vi.mock("electron", () => ({ app, autoUpdater: updater, dialog: { showMessageBox } }));
vi.mock("./main-manager", () => ({
  mainBridge: {
    handle: (channel: string, run: (data?: unknown, event?: unknown) => void) => handlers.set(channel, run),
    emit: (window: unknown, channel: string, data: unknown) => emit(window, channel, data),
  },
}));

const { QuitGuard } = await import("./quit");

let visible: boolean;
let guard: InstanceType<typeof QuitGuard>;

/** Asks the app to quit; whether the guard held it back. */
function requestQuit(): boolean {
  const event = { defaultPrevented: false, preventDefault: () => void (event.defaultPrevented = true) };
  app.emit("before-quit", event);
  return event.defaultPrevented;
}

const fakeWindow = (loading = false) => ({
  isDestroyed: () => false,
  webContents: { isLoading: () => loading },
}) as unknown as import("electron").BrowserWindow;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  emit.mockReset();
  app.removeAllListeners();
  updater.removeAllListeners();
  visible = true;
  guard = new QuitGuard({ visible: () => visible, show: async () => { }, current: () => null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("QuitGuard", () => {
  it("only accepts unload acknowledgements from the editor being unloaded", async () => {
    const window = fakeWindow();
    const other = fakeWindow();
    const result = guard.flush(window, true);
    const { id } = emit.mock.lastCall![2] as { id: string };
    handlers.get("app:flush-done")!({ id, saved: true }, { sender: other.webContents });
    handlers.get("app:flush-done")!({ id, saved: false }, { sender: window.webContents });
    await expect(result).resolves.toBe(false);
  });
  it("asks in the window, and quits once the page confirms", async () => {
    emit.mockImplementationOnce(() => handlers.get("app:quit-shown")!());
    expect(requestQuit()).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(emit).toHaveBeenCalledOnce();
    expect(showMessageBox).not.toHaveBeenCalled();
    expect(app.quit).not.toHaveBeenCalled();

    handlers.get("app:quit")!();
    expect(app.quit).toHaveBeenCalledOnce();
    expect(requestQuit()).toBe(false);
  });

  it("asks natively when the page does not answer", async () => {
    requestQuit();
    await vi.advanceTimersByTimeAsync(5000);
    expect(showMessageBox).toHaveBeenCalledOnce();
  });

  it("asks natively without a window, and asks again after a cancel", async () => {
    visible = false;
    requestQuit();
    await vi.advanceTimersByTimeAsync(0);
    expect(emit).not.toHaveBeenCalled();
    expect(app.quit).not.toHaveBeenCalled();

    showMessageBox.mockResolvedValueOnce({ response: 0 });
    expect(requestQuit()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(app.quit).toHaveBeenCalledOnce();
  });

  it("says how many projects will close in the page and the native dialog", async () => {
    guard = new QuitGuard({
      visible: () => visible,
      show: async () => { },
      current: () => null,
      projects: () => 3,
    });
    emit.mockImplementationOnce(() => handlers.get("app:quit-shown")!());
    requestQuit();
    await vi.advanceTimersByTimeAsync(0);
    expect(emit.mock.calls[0]![2]).toEqual({ name: "Orbital", count: 3 });

    visible = false;
    requestQuit();
    await vi.advanceTimersByTimeAsync(0);
    expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      detail: expect.stringContaining("3 projects"),
    }));
  });

  it("asks once with several windows and flushes each before quitting", async () => {
    const first = fakeWindow();
    const second = fakeWindow();
    guard = new QuitGuard({
      visible: () => visible,
      show: async () => { },
      current: () => first,
      all: () => [first, second],
      projects: () => 2,
    });
    emit.mockImplementationOnce(() => handlers.get("app:quit-shown")!());
    requestQuit();
    await vi.advanceTimersByTimeAsync(0);
    const asks = emit.mock.calls.filter(([, channel]) => channel === "app:quit-requested");
    expect(asks[0]).toEqual([first, "app:quit-requested", { name: "Orbital", count: 2 }]);

    handlers.get("app:quit")!();
    expect(app.quit).not.toHaveBeenCalled();
    const flushes = emit.mock.calls
      .filter(([, channel]) => channel === "app:flush-requested")
      .map(([window, , data]) => ({ window, id: (data as { id: string }).id }));
    expect(flushes.map(({ window }) => window)).toEqual([first, second]);
    for (const { id, window } of flushes) handlers.get("app:flush-done")!({ id, saved: true }, { sender: window.webContents });
    await vi.advanceTimersByTimeAsync(0);
    expect(app.quit).toHaveBeenCalledOnce();
  });

  it("quits after the bounded flush wait even when a page never answers", async () => {
    const hung = fakeWindow();
    guard = new QuitGuard({
      visible: () => true,
      show: async () => { },
      current: () => hung,
      all: () => [hung],
      projects: () => 1,
    });
    emit.mockImplementationOnce(() => handlers.get("app:quit-shown")!());
    requestQuit();
    await vi.advanceTimersByTimeAsync(0);
    handlers.get("app:quit")!();
    expect(app.quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(app.quit).toHaveBeenCalledOnce();
  });

  it("never holds back an update or a system shutdown", () => {
    updater.emit("before-quit-for-update");
    expect(requestQuit()).toBe(false);

    app.removeAllListeners();
    guard = new QuitGuard({ visible: () => visible, show: async () => { }, current: () => null });
    guard.allow();
    expect(requestQuit()).toBe(false);
  });
});
