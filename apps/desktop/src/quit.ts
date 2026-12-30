/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Asks before the app quits, since quitting also ends the agents' access to it.
// The question is the editor's own dialog while its window is out; a native one
// when there is no window to ask in, or its page does not answer.

import { app, autoUpdater, dialog } from "electron";
import { randomUUID } from "node:crypto";

import { MAIN_CHANNELS } from "./main-channels";
import { mainBridge } from "./main-manager";
import type { BrowserWindow } from "electron";
import type { WindowHost } from "./window-host";

/** Longest the page may take to put its dialog up before the native one is used. */
const SHOWN_TIMEOUT = 1500;
/** Longest the windows may take to finish writing pending edits before quitting anyway. */
const FLUSH_TIMEOUT = 2000;

type QuitWindows = Pick<WindowHost, "visible" | "show" | "current"> & {
  all?(): BrowserWindow[];
  projects?(): number;
};

function isQuiet(window: BrowserWindow): boolean {
  if (window.isDestroyed?.()) return true;
  const contents = (window as { webContents?: { isLoading?: () => boolean } }).webContents;
  return contents?.isLoading?.() ?? false;
}

export class QuitGuard {
  private readonly windows: QuitWindows;
  private allowed = false;
  private asking = false;
  private leaving = false;
  private done = false;
  private onShown: (() => void) | null = null;
  private readonly pendingFlushes = new Map<string, { window: BrowserWindow; done(saved: boolean): void }>();

  constructor(windows: QuitWindows) {
    this.windows = windows;
    // First in line: the other listeners skip a quit that is already prevented.
    app.prependListener("before-quit", (event) => {
      if (this.done || !app.isReady()) return;
      if (this.allowed && !this.leaving) return;
      event.preventDefault();
      if (this.leaving) return;
      void this.ask();
    });
    autoUpdater.on("before-quit-for-update", () => this.allow());
    mainBridge.handle(MAIN_CHANNELS.APP_QUIT_SHOWN, () => this.onShown?.());
    mainBridge.handle(MAIN_CHANNELS.APP_QUIT, () => this.quit());
    mainBridge.handle(MAIN_CHANNELS.APP_FLUSH_DONE, ({ id, saved }, event) => {
      const pending = this.pendingFlushes.get(id);
      if (!pending || pending.window.isDestroyed() || pending.window.webContents !== event.sender) return;
      pending.done(saved === true);
    });
  }

  /** Lets the next quit through unasked: the system is shutting down, or an update installs. */
  allow(): void {
    this.allowed = true;
  }

  /** Quits without asking, first giving every open window a bounded moment to write pending edits. */
  quit(): void {
    if (this.leaving) return;
    this.leaving = true;
    const targets = (this.windows.all?.() ?? []).filter((window) => !isQuiet(window));
    if (targets.length === 0) {
      this.finish();
      return;
    }
    void Promise.all(targets.map((window) => this.flush(window))).then(() => this.finish());
  }

  private finish(): void {
    this.done = true;
    this.allow();
    app.quit();
  }

  /** An idle editor stays alive if writes fail or the renderer never answers. */
  flush(window: BrowserWindow, unloading = false): Promise<boolean> {
    if (isQuiet(window)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const id = randomUUID();
      const done = (saved: boolean) => {
        clearTimeout(timeout);
        this.pendingFlushes.delete(id);
        resolve(saved);
      };
      const timeout = setTimeout(() => done(false), unloading ? 10_000 : FLUSH_TIMEOUT);
      this.pendingFlushes.set(id, { window, done });
      mainBridge.emit(window, MAIN_CHANNELS.APP_FLUSH_REQUESTED, unloading ? { id, unloading } : { id });
    });
  }

  private detail(): string {
    const count = this.windows.projects?.() ?? 0;
    return count > 1
      ? `Quitting will close ${count} projects and stop any exports or agents still working. To continue, reopen the app.`
      : "Quitting will close the app and stop any exports or agents still working. To continue, reopen the app.";
  }

  private async ask(): Promise<void> {
    if (this.asking) return;
    this.asking = true;
    try {
      if (this.windows.visible() && (await this.askInWindow())) return;
      if (process.platform === "darwin") app.focus({ steal: true });
      const { response } = await dialog.showMessageBox({
        type: "question",
        message: `Quit ${app.name}?`,
        detail: this.detail(),
        buttons: ["Quit", "Cancel"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) this.quit();
    } finally {
      this.asking = false;
    }
  }

  /** Whether the page put its dialog up; its Quit button comes back as APP_QUIT. */
  private async askInWindow(): Promise<boolean> {
    await this.windows.show();
    return new Promise((resolve) => {
      const settle = (shown: boolean) => {
        clearTimeout(timeout);
        this.onShown = null;
        resolve(shown);
      };
      const timeout = setTimeout(() => settle(false), SHOWN_TIMEOUT);
      this.onShown = () => settle(true);
      mainBridge.emit(this.windows.current(), MAIN_CHANNELS.APP_QUIT_REQUESTED, {
        name: app.name,
        count: this.windows.projects?.() ?? 0,
      });
    });
  }
}
