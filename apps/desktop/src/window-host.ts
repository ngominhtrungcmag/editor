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
  /** Whether the window is showing, or whether calls are running, changed. */
  onChange(): void;
  /** The user closed the window (not quitting or hiding all). */
  onClose?(window: BrowserWindow): void;
  /** The window came out, or was focused. */
  onOut?(window: BrowserWindow): void;
};

/** Longest a first show waits for the page to paint before showing it anyway. */
const FIRST_PAINT_TIMEOUT = 5000;

/** How long a closed window stays loaded while another is out: enough for its last edits to be written. */
const CLOSED_IDLE_MS = 5000;

type Entry = {
  window: BrowserWindow;
  painted: Promise<void>;
  // Whether the user should be seeing the window: set by `show`, cleared by
  // `hide`. Not `isVisible()`, which a minimize or ⌘H also clears — neither
  // of those is the user putting the window away, so neither lets it idle
  // out or takes the Dock icon.
  shown: boolean;
  /** Put away with all the others, so it comes back with them. */
  hiddenWithAll: boolean;
  busy: boolean;
  idleTimer: NodeJS.Timeout | null;
};

export class WindowHost {
  private readonly deps: WindowHostDeps;
  // Least recently focused first.
  private entries: Entry[] = [];
  private holds = 0;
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
    return this.holds > 0;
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
    const entry: Entry = { window, painted, shown: false, hiddenWithAll: false, busy: false, idleTimer: null };
    this.entries.push(entry);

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
      this.putAway(entry);
    });
    window.on("closed", () => {
      this.clearIdle(entry);
      this.entries = this.entries.filter((other) => other !== entry);
      this.deps.onChange();
    });

    this.scheduleIdle(entry);
    return window;
  }

  /**
   * Shows and focuses `window`. Without one: the current window, created when
   * there is none, along with those last put away together with it.
   * With `focus` false it comes out without taking the keyboard from what the user is in.
   */
  async show(window?: BrowserWindow, focus = true): Promise<void> {
    if (!window) this.acquire();
    const target = window ? this.entries.find((entry) => entry.window === window) : this.currentEntry();
    if (!target) return;
    const entries = window ? [target] : [...this.entries.filter((entry) => entry.hiddenWithAll && entry !== target), target];
    for (const entry of entries) {
      entry.shown = true;
      entry.hiddenWithAll = false;
      this.clearIdle(entry);
    }
    // Before the window: shown by an app without a Dock icon, it would not
    // come to the front.
    if (process.platform === "darwin") await app.dock?.show();
    for (const entry of entries) {
      await entry.painted;
      if (entry.window.isDestroyed() || !entry.shown) continue;
      if (entry.window.isMinimized()) entry.window.restore();
      if (focus) entry.window.show();
      else entry.window.showInactive();
      this.deps.onOut?.(entry.window);
    }
    if (target.window.isDestroyed() || !target.shown) return;
    if (focus) {
      target.window.focus();
      if (process.platform === "darwin") app.focus({ steal: true });
    }
    this.deps.onChange();
  }

  /** Puts every window away. They stay loaded until they idle out. */
  hide(): void {
    for (const entry of this.entries.filter((entry) => entry.shown)) {
      entry.hiddenWithAll = true;
      this.putAway(entry);
    }
  }

  /** Keeps the windows from idling out until the returned release is called. */
  hold(): () => void {
    this.holds++;
    for (const entry of this.entries) this.clearIdle(entry);
    if (this.holds === 1) this.deps.onChange();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds--;
      for (const entry of this.entries) this.scheduleIdle(entry);
      if (this.holds === 0) this.deps.onChange();
    };
  }

  /** Work `window`'s renderer started itself (an export from the UI) that must not be cut off. */
  setBusy(busy: boolean, window: BrowserWindow | null = this.current()): void {
    const entry = this.entries.find((entry) => entry.window === window);
    if (!entry) return;
    entry.busy = busy;
    this.scheduleIdle(entry);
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
    this.scheduleIdle(entry);
    this.deps.onChange();
  }

  private scheduleIdle(entry: Entry): void {
    this.clearIdle(entry);
    if (!this.idle(entry)) return;
    // The last window waits for agents; one closed beside another is done with.
    const delay = !entry.hiddenWithAll && this.visible() ? CLOSED_IDLE_MS : this.deps.idleMs;
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      if (this.idle(entry)) entry.window.destroy();
    }, delay);
  }

  private idle(entry: Entry): boolean {
    return !entry.window.isDestroyed() && !entry.shown && this.holds === 0 && !entry.busy;
  }

  private clearIdle(entry: Entry): void {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
}
