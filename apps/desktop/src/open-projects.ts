/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Which window has which project open. A project is open in one window at a
// time: two editors over one folder would write over each other.

import { dirname, resolve } from "node:path";
import { isProjectFile } from "./project-file";

import type { BrowserWindow } from "electron";

export class OpenProjects {
  private readonly dirs = new Map<BrowserWindow, string>();

  /** The folder open in `window`. */
  dirOf(window: BrowserWindow | null): string | null {
    return (window && this.dirs.get(window)) ?? null;
  }

  /** The window that has `path` open: a project folder, or the `.orbital` file in it. */
  windowOf(path: string): BrowserWindow | null {
    const wanted = resolve(path);
    const parent = isProjectFile(wanted) ? dirname(wanted) : wanted;
    for (const { dir, window } of this.list()) if (dir === wanted || dir === parent) return window;
    return null;
  }

  list(): { dir: string; window: BrowserWindow }[] {
    return [...this.dirs].filter(([window]) => !window.isDestroyed()).map(([window, dir]) => ({ dir, window }));
  }

  /** Gives `dir` to `window`; false, and nothing changes, when another window has it. */
  claim(window: BrowserWindow, dir: string): boolean {
    const owner = this.windowOf(dir);
    if (owner && owner !== window) return false;
    this.dirs.set(window, resolve(dir));
    return true;
  }

  release(window: BrowserWindow): void {
    this.dirs.delete(window);
  }

  /** Throws when a window other than `window` has `dir` open, for what would pull the folder from under it. */
  refuseElsewhere(window: BrowserWindow | null, dir: string): void {
    const owner = this.windowOf(dir);
    if (owner && owner !== window) throw new Error("This project is open in another window. Close it there first.");
  }
}
