/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const updater = new EventEmitter();
const showMessageBox = vi.fn(async () => ({ response: 1 }));
const app = Object.assign(new EventEmitter(), { name: "Orbital", isReady: () => true, focus: vi.fn(), quit: vi.fn() });
const handlers = new Map<string, () => void>();
const emit = vi.fn();

vi.mock("electron", () => ({ app, autoUpdater: updater, dialog: { showMessageBox } }));
vi.mock("./main-manager", () => ({
  mainBridge: { handle: (channel: string, run: () => void) => handlers.set(channel, run), emit },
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

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  app.removeAllListeners();
  updater.removeAllListeners();
  visible = true;
  guard = new QuitGuard({ visible: () => visible, show: async () => { }, current: () => null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("QuitGuard", () => {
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

  it("never holds back an update or a system shutdown", () => {
    updater.emit("before-quit-for-update");
    expect(requestQuit()).toBe(false);

    app.removeAllListeners();
    guard = new QuitGuard({ visible: () => visible, show: async () => { }, current: () => null });
    guard.allow();
    expect(requestQuit()).toBe(false);
  });
});
