/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const appEvents = new EventEmitter();
const updaterEvents = new EventEmitter();
const dock = { show: vi.fn(async () => { }), hide: vi.fn() };

vi.mock("electron", () => ({
  app: { on: (event: string, listener: (event: unknown) => void) => appEvents.on(event, listener), dock, focus: () => { } },
  autoUpdater: { on: (event: string, listener: () => void) => updaterEvents.on(event, listener) },
}));

const { WindowHost } = await import("./window-host");

/** Just enough of a BrowserWindow: visibility, close and destroy. */
class FakeWindow extends EventEmitter {
  destroyed = false;
  isVisibleNow = false;
  loading = false;
  crashed = false;
  webContents = Object.assign(new EventEmitter(), { isLoading: () => this.loading, isCrashed: () => this.crashed });
  isDestroyed = () => this.destroyed;
  isVisible = () => this.isVisibleNow;
  isFullScreen = () => false;
  isMinimized = () => false;
  show = () => void (this.isVisibleNow = true);
  hide = () => void (this.isVisibleNow = false);
  focused = 0;
  focus = () => void this.focused++;
  showInactive = () => void (this.isVisibleNow = true);
  restore = () => { };
  startReload(): void {
    this.loading = true;
    this.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  }
  finishReload(): void {
    this.loading = false;
    this.crashed = false;
    this.webContents.emit("did-stop-loading");
  }
  close(): void {
    const event = { defaultPrevented: false, preventDefault: () => void (event.defaultPrevented = true) };
    this.emit("close", event);
    if (!event.defaultPrevented) this.destroy();
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("closed");
  }
}

const IDLE = 60_000;
let created: FakeWindow[];
let host: InstanceType<typeof WindowHost>;
let closedByUser: FakeWindow[];
let windowCounts: number[];
let flush: (window: FakeWindow) => Promise<boolean>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  appEvents.removeAllListeners();
  updaterEvents.removeAllListeners();
  created = [];
  closedByUser = [];
  windowCounts = [];
  flush = async () => true;
  host = new WindowHost({
    create: () => {
      const window = new FakeWindow();
      created.push(window);
      // Painted right away, so `show` does not wait.
      queueMicrotask(() => window.emit("ready-to-show"));
      return window as never;
    },
    idleMs: IDLE,
    prepareToUnload: (window) => flush(window as never),
    onChange: () => { },
    onWindowCountChange: () => void windowCounts.push(host.all().length),
    onClose: (window) => void closedByUser.push(window as never),
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("WindowHost", () => {
  it("updates preview resource recipients on open and destroy, counting hidden windows until they unload", async () => {
    await host.show();
    const second = host.open();
    await host.show(second);
    second.close();
    expect(host.all()).toHaveLength(2);
    expect(windowCounts).toEqual([1, 2]);
    expect(await host.releaseIdle()).toBe(1);
    expect(windowCounts).toEqual([1, 2, 1]);
  });
  it("creates the window only when something needs it, and reuses it", () => {
    expect(host.current()).toBeNull();
    expect(host.acquire().fresh).toBe(true);
    expect(host.acquire().fresh).toBe(false);
    expect(created).toHaveLength(1);
    expect(host.visible()).toBe(false);
  });

  it("destroys a hidden window once it has sat unused for the idle time", async () => {
    host.acquire();
    vi.advanceTimersByTime(IDLE - 1);
    expect(host.current()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(host.current()).toBeNull();
    expect(host.acquire().fresh).toBe(true);
  });

  it("keeps only the target of an agent call alive, and counts its idle time from release", async () => {
    const target = host.acquire().window;
    const other = host.open();
    const release = host.hold(target);
    await vi.advanceTimersByTimeAsync(IDLE * 2);
    expect(other.isDestroyed()).toBe(true);
    expect(host.current()).not.toBeNull();
    release();
    release();
    vi.advanceTimersByTime(IDLE - 1);
    expect(host.current()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(host.current()).toBeNull();
  });

  it("keeps the window while the renderer reports work of its own", async () => {
    host.acquire();
    host.setBusy(true);
    vi.advanceTimersByTime(IDLE * 2);
    expect(host.current()).not.toBeNull();
    host.setBusy(false);
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(host.current()).toBeNull();
  });

  it("never idles out a window the user has open, and gives the app a Dock icon while it is", async () => {
    await host.show();
    expect(host.visible()).toBe(true);
    expect(dock.show).toHaveBeenCalled();
    vi.advanceTimersByTime(IDLE * 2);
    expect(host.current()).not.toBeNull();
  });

  it("hides the window when the user closes it, and idles it out from there", async () => {
    await host.show();
    const window = created[0]!;
    window.close();
    expect(window.isDestroyed()).toBe(false);
    expect(closedByUser).toEqual([window]);
    expect(host.visible()).toBe(false);
    expect(dock.hide).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(window.isDestroyed()).toBe(true);
  });

  it("lets the window close when the app quits", async () => {
    await host.show();
    appEvents.emit("before-quit", { defaultPrevented: false });
    created[0]!.close();
    expect(closedByUser).toEqual([]);
    expect(created[0]!.isDestroyed()).toBe(true);
    expect(host.current()).toBeNull();
  });

  it("still hides on close after a quit that was called off", async () => {
    await host.show();
    appEvents.emit("before-quit", { defaultPrevented: true });
    created[0]!.close();
    expect(created[0]!.isDestroyed()).toBe(false);
  });

  it("drops a window closed beside another soon, and keeps the other", async () => {
    await host.show();
    const second = host.open("/projects/b") as unknown as FakeWindow;
    await host.show(second as never);
    second.close();
    expect(host.visible()).toBe(true);
    expect(dock.hide).not.toHaveBeenCalled();
    expect(host.current()).toBe(created[0]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(second.isDestroyed()).toBe(true);
    expect(created[0]!.isDestroyed()).toBe(false);
  });

  it("brings a window out without taking the keyboard", async () => {
    await host.show();
    const second = host.open() as unknown as FakeWindow;
    await host.show(second as never, false);
    expect(second.isVisible()).toBe(true);
    expect(second.focused).toBe(0);
    vi.advanceTimersByTime(IDLE * 2);
    expect(second.isDestroyed()).toBe(false);
  });

  it("keeps a closed window while its own renderer is busy", async () => {
    await host.show();
    const second = host.open() as unknown as FakeWindow;
    await host.show(second as never);
    host.setBusy(true, second as never);
    second.close();
    vi.advanceTimersByTime(IDLE * 2);
    expect(second.isDestroyed()).toBe(false);
    host.setBusy(false, second as never);
    await vi.advanceTimersByTimeAsync(5000);
    expect(second.isDestroyed()).toBe(true);
  });

  it("brings back just the most recently used window after hiding the app", async () => {
    await host.show();
    const second = host.open() as unknown as FakeWindow;
    await host.show(second as never);
    created[0]!.emit("focus");
    host.hide();
    expect(host.visible()).toBe(false);
    await host.show();
    expect(created.map((window) => window.isVisibleNow)).toEqual([true, false]);
    expect(host.current()).toBe(created[0]);
  });

  it("keeps at most one idle hidden window warm after a short grace period", async () => {
    const first = host.open();
    const second = host.open();
    await vi.advanceTimersByTimeAsync(5000);
    expect(first.isDestroyed()).toBe(true);
    expect(second.isDestroyed()).toBe(false);
  });

  it("keeps a window if it cannot confirm that edits were saved", async () => {
    flush = async () => false;
    const window = host.open();
    expect(await host.releaseIdle()).toBe(0);
    expect(window.isDestroyed()).toBe(false);
  });

  it("retries unload once a hidden editor finishes a reload past its idle deadline", async () => {
    await host.show();
    const window = host.open() as unknown as FakeWindow;
    await host.show(window as never);
    window.close();
    window.startReload();
    flush = vi.fn(async (target) => !target.loading);

    await vi.advanceTimersByTimeAsync(5000);
    expect(window.isDestroyed()).toBe(false);
    expect(flush).not.toHaveBeenCalled();
    window.finishReload();
    await vi.advanceTimersByTimeAsync(5000);
    expect(flush).toHaveBeenCalledExactlyOnceWith(window);
    expect(window.isDestroyed()).toBe(true);
  });

  it("does not repeat a failed save after the deferred unload retry", async () => {
    const window = host.open() as unknown as FakeWindow;
    window.startReload();
    flush = vi.fn(async () => false);

    await vi.advanceTimersByTimeAsync(IDLE);
    window.finishReload();
    await vi.advanceTimersByTimeAsync(IDLE * 3);

    expect(flush).toHaveBeenCalledExactlyOnceWith(window);
    expect(window.isDestroyed()).toBe(false);
  });

  it("rejects a flush acknowledgement from before the current document reloaded", async () => {
    let saved!: (ok: boolean) => void;
    flush = () => new Promise((resolve) => { saved = resolve; });
    const window = host.open() as unknown as FakeWindow;
    const releasing = host.releaseIdle();

    window.startReload();
    window.finishReload();
    saved(true);

    expect(await releasing).toBe(0);
    expect(window.isDestroyed()).toBe(false);
    flush = vi.fn(async () => false);
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(flush).toHaveBeenCalledExactlyOnceWith(window);
    expect(window.isDestroyed()).toBe(false);
  });

  it("clears a lost renderer's stale busy flag, while preserving holds and requiring a new flush", async () => {
    const window = host.open() as unknown as FakeWindow;
    const release = host.hold(window as never);
    host.setBusy(true, window as never);
    flush = vi.fn(async () => true);

    window.crashed = true;
    window.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    expect(await host.releaseIdle()).toBe(0);
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(window.isDestroyed()).toBe(false);
    expect(flush).not.toHaveBeenCalled();

    release();
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(await host.releaseIdle()).toBe(0);
    expect(flush).not.toHaveBeenCalled();
    const holdDuringReload = host.hold(window as never);
    window.startReload();
    window.finishReload();
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(flush).not.toHaveBeenCalled();
    holdDuringReload();
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(flush).toHaveBeenCalledExactlyOnceWith(window);
    expect(window.isDestroyed()).toBe(true);
  });

  it("keeps a window that the user reopens while its edits are flushing", async () => {
    let saved!: (ok: boolean) => void;
    flush = () => new Promise((resolve) => { saved = resolve; });
    const window = host.open();
    const releasing = host.releaseIdle();
    await host.show(window);
    saved(true);
    expect(await releasing).toBe(0);
    expect(window.isDestroyed()).toBe(false);
  });

  it("does not reuse an earlier flush after a new agent call uses the window", async () => {
    let saved!: (ok: boolean) => void;
    flush = () => new Promise((resolve) => { saved = resolve; });
    const window = host.open();
    const releasing = host.releaseIdle();
    const release = host.hold(window);
    release();
    saved(true);
    expect(await releasing).toBe(0);
    expect(window.isDestroyed()).toBe(false);
    flush = async () => true;
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(window.isDestroyed()).toBe(true);
  });

  it("releases only idle hidden editors from the memory action", async () => {
    const visible = host.open();
    await host.show(visible);
    const busy = host.open();
    host.setBusy(true, busy);
    const idle = host.open();
    expect(await host.releaseIdle()).toBe(1);
    expect(idle.isDestroyed()).toBe(true);
    expect(host.all()).toEqual([visible, busy]);
  });

  it("lets the window close when an update quits the app to install", async () => {
    await host.show();
    updaterEvents.emit("before-quit-for-update");
    created[0]!.close();
    expect(created[0]!.isDestroyed()).toBe(true);
  });
});
