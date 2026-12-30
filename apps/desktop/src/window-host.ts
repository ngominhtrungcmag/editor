/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The editor windows' lifecycle, one project to a window. The app runs in the background while agents
// use it — a tray icon, no Dock icon, no window — and the window, and with it
// the renderer that answers most tools, only exists while something needs
// it: a tool call, or the user. Hidden and unused for long enough, it is torn
// down again, and the app is back to its main process alone.
//
// Everything that shows, hides or needs the window comes through here, so
// the Dock icon (macOS) follows whether the window is showing, and closing
// the window hides it rather than ending what the renderer is doing.

import { app, autoUpdater } from "electron";

import type { BrowserWindow } from "electron";

export type WindowHostDeps = {
  /** A new window, not shown; loading starts right away, at `route` when one is given. */
  create(route?: string): BrowserWindow;
  /** How long a hidden window may sit unused before it is destroyed. */
  idleMs: number;
  /** A hidden editor may only be destroyed once its pending edits are saved. */
  prepareToUnload(window: BrowserWindow): Promise<boolean>;
  /** Whether the window is showing, or whether calls are running, changed. */
  onChange(): void;
  /** A renderer was added or destroyed. Hidden windows still hold resources. */
  onWindowCountChange?(): void;
  /** The user closed the window (not quitting or hiding all). */
  onClose?(window: BrowserWindow): void;
  /** The window came out, or was focused. */
  onOut?(window: BrowserWindow): void;
};

/** Longest a first show waits for the page to paint before showing it anyway. */
const FIRST_PAINT_TIMEOUT = 5000;

/** A short reuse window for hidden editors beyond the single warm slot. */
const EXTRA_IDLE_MS = 5000;

type Entry = {
  window: BrowserWindow;
  painted: Promise<void>;
  // Whether the user should be seeing the window: set by `show`, cleared by
  // `hide`. Not `isVisible()`, which a minimize or ⌘H also clears — neither
  // of those is the user putting the window away, so neither lets it idle
  // out or takes the Dock icon.
  shown: boolean;
  closedByUser: boolean;
  busy: boolean;
  holds: number;
  useRevision: number;
  unloading: Promise<boolean> | null;
  waitingForLoad: boolean;
  idleDelay: number | null;
  idleTimer: NodeJS.Timeout | null;
};

export class WindowHost {
  private readonly deps: WindowHostDeps;
  // Least recently focused first.
  private entries: Entry[] = [];
  private activities = 0;
  private quitting = false;

  constructor(deps: WindowHostDeps) {
    this.deps = deps;
    app.on("before-quit", (event) => {
      if (!event.defaultPrevented) this.quitting = true;
    });
    // quitAndInstall closes the windows before `before-quit`; a close turned
    // into a hide there would leave the app running and the update unapplied.
    autoUpdater.on("before-quit-for-update", () => {
      this.quitting = true;
    });
  }

  /** The window used last, one that is out before one that is not; null when there is none. */
  current(): BrowserWindow | null {
    return this.currentEntry()?.window ?? null;
  }

  /** Every window there is, hidden ones included. */
  all(): BrowserWindow[] {
    return this.entries.filter(({ window }) => !window.isDestroyed()).map(({ window }) => window);
  }

  /** Whether any window is out for the user (minimized counts). */
  visible(): boolean {
    return this.entries.some((entry) => entry.shown);
  }

  /** Whether any call is holding the windows. */
  active(): boolean {
    return this.activities > 0;
  }

  /** The current window, created hidden when there is none; `fresh` when this call created it. */
  acquire(): { window: BrowserWindow; fresh: boolean } {
    const existing = this.current();
    return existing ? { window: existing, fresh: false } : { window: this.open(), fresh: true };
  }

  /** Another window, not shown. */
  open(route?: string): BrowserWindow {
    const window = this.deps.create(route);
    const painted = new Promise<void>((resolve) => {
      let settled = false;
      let timeout: NodeJS.Timeout | undefined;
      const settle = () => {
        if (settled) return;
        settled = true;
        if (timeout) clearTimeout(timeout);
        resolve();
      };
      window.once("ready-to-show", settle);
      timeout = setTimeout(settle, FIRST_PAINT_TIMEOUT);
    });
    const entry: Entry = {
      window, painted, shown: false, closedByUser: false, busy: false, holds: 0,
      useRevision: 0, unloading: null, waitingForLoad: false, idleDelay: null, idleTimer: null,
    };
    this.entries.push(entry);

    window.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      // A save confirmation for the old document cannot authorize unloading its replacement.
      if (isMainFrame && !isSameDocument) entry.useRevision++;
    });
    window.webContents.on("did-stop-loading", () => {
      if (!entry.waitingForLoad || window.webContents.isCrashed()) return;
      entry.waitingForLoad = false;
      this.scheduleIdle();
    });
    window.webContents.on("render-process-gone", () => {
      // The old renderer can no longer report the end of its export or save.
      // Keep the window until a recovered page can confirm its edits are saved.
      entry.busy = false;
      entry.useRevision++;
      entry.waitingForLoad = true;
      this.scheduleIdle();
    });
    window.on("focus", () => {
      this.entries = [...this.entries.filter((other) => other !== entry), entry];
      this.deps.onOut?.(window);
    });
    // Closing puts the window away; only quitting ends it (and idling out,
    // which destroys it without a `close`).
    window.on("close", (event) => {
      if (this.quitting) return;
      this.deps.onClose?.(window);
      event.preventDefault();
      entry.closedByUser = true;
      this.putAway(entry);
    });
    window.on("closed", () => {
      this.clearIdle(entry);
      this.entries = this.entries.filter((other) => other !== entry);
      this.scheduleIdle();
      this.deps.onWindowCountChange?.();
      this.deps.onChange();
    });

    this.scheduleIdle();
    this.deps.onWindowCountChange?.();
    return window;
  }

  /**
   * Shows and focuses `window`. Without one: just the current window, created
   * when there is none.
   * With `focus` false it comes out without taking the keyboard from what the user is in.
   */
  async show(window?: BrowserWindow, focus = true): Promise<void> {
    if (!window) this.acquire();
    const target = window ? this.entries.find((entry) => entry.window === window) : this.currentEntry();
    if (!target) return;
    target.shown = true;
    target.closedByUser = false;
    target.useRevision++;
    this.scheduleIdle();
    // Before the window: shown by an app without a Dock icon, it would not
    // come to the front.
    if (process.platform === "darwin") await app.dock?.show();
    await target.painted;
    if (target.window.isDestroyed() || !target.shown) return;
    if (target.window.isMinimized()) target.window.restore();
    if (focus) target.window.show();
    else target.window.showInactive();
    this.deps.onOut?.(target.window);
    if (focus) {
      target.window.focus();
      if (process.platform === "darwin") app.focus({ steal: true });
    }
    this.deps.onChange();
  }

  /** Puts every window away. They stay loaded until they idle out. */
  hide(): void {
    for (const entry of this.entries.filter((entry) => entry.shown)) this.putAway(entry);
  }

  /** Activity for the tray; main-process tools do not pin any editor. */
  activity(): () => void {
    if (++this.activities === 1) this.deps.onChange();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.activities === 0) this.deps.onChange();
    };
  }

  /** Pins only the editor a queued or running operation uses. */
  hold(window: BrowserWindow): () => void {
    const entry = this.entries.find((candidate) => candidate.window === window);
    if (!entry) return () => {};
    entry.holds++;
    entry.useRevision++;
    this.scheduleIdle();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      entry.holds--;
      this.scheduleIdle();
    };
  }

  /** Frees even the warm editor, but never an open or busy one. */
  async releaseIdle(): Promise<number> {
    const released = await Promise.all(this.entries.filter((entry) => this.idle(entry)).map((entry) => this.unload(entry)));
    return released.filter(Boolean).length;
  }

  /** Work `window`'s renderer started itself (such as an export) that must not be cut off. */
  setBusy(busy: boolean, window: BrowserWindow | null = this.current()): void {
    const entry = this.entries.find((entry) => entry.window === window);
    if (!entry) return;
    entry.busy = busy;
    if (busy) entry.useRevision++;
    this.scheduleIdle();
  }

  private currentEntry(): Entry | undefined {
    const live = this.entries.filter(({ window }) => !window.isDestroyed());
    return live.findLast((entry) => entry.shown) ?? live.at(-1);
  }

  private putAway(entry: Entry): void {
    const { window } = entry;
    if (window.isDestroyed()) return;
    // Hiding a full-screen window leaves its empty Space behind.
    if (window.isFullScreen()) {
      window.once("leave-full-screen", () => this.putAway(entry));
      window.setFullScreen(false);
      return;
    }
    entry.shown = false;
    window.hide();
    if (process.platform === "darwin" && !this.visible()) app.dock?.hide();
    this.scheduleIdle();
    this.deps.onChange();
  }

  private scheduleIdle(): void {
    const warm = this.entries.findLast((entry) => this.idle(entry) && (!entry.closedByUser || !this.visible()));
    for (const entry of this.entries) {
      const delay = this.idle(entry) && !entry.unloading && !entry.waitingForLoad
        ? (entry === warm ? this.deps.idleMs : EXTRA_IDLE_MS) : null;
      if (delay === entry.idleDelay) continue;
      this.clearIdle(entry);
      if (delay === null) continue;
      entry.idleDelay = delay;
      entry.idleTimer = setTimeout(() => void this.unload(entry), delay);
    }
  }

  private unload(entry: Entry): Promise<boolean> {
    if (!this.idle(entry)) return Promise.resolve(false);
    if (entry.unloading) return entry.unloading;
    if (entry.waitingForLoad) return Promise.resolve(false);
    this.clearIdle(entry);
    if (entry.window.webContents.isLoading() || entry.window.webContents.isCrashed()) {
      entry.waitingForLoad = true;
      return Promise.resolve(false);
    }
    const useRevision = entry.useRevision;
    entry.unloading = this.deps.prepareToUnload(entry.window).then((saved) => {
      if (!saved || useRevision !== entry.useRevision || !this.idle(entry)) return false;
      entry.window.destroy();
      return true;
    }).catch((error) => {
      console.warn("[windows] Could not prepare editor for unload:", error);
      return false;
    }).finally(() => {
      entry.unloading = null;
      if (useRevision !== entry.useRevision) this.scheduleIdle();
    });
    return entry.unloading;
  }

  private idle(entry: Entry): boolean {
    return !this.quitting && !entry.window.isDestroyed() && !entry.shown && entry.holds === 0 && !entry.busy;
  }

  private clearIdle(entry: Entry): void {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    entry.idleDelay = null;
  }
}
