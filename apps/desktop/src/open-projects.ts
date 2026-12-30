/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Which window has which project open. A project is open in one window at a
// time: two editors over one folder would write over each other.

import { realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { isProjectFile } from "./project-file";

import type { BrowserWindow } from "electron";

// One spelling per folder: a shell reports its directory with links resolved, the editor as it was opened.
function canonical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

export function projectFolderIn(path: string, dirs: string[]): string | null {
  const wanted = resolve(path);
  const folders = [canonical(wanted), ...(isProjectFile(wanted) ? [canonical(dirname(wanted))] : [])];
  return dirs.find((dir) => folders.includes(canonical(dir))) ?? null;
}

export function projectFolderAround(path: string, dirs: string[]): string | null {
  const inside = canonical(path) + sep;
  const folders = dirs.map((dir) => ({ dir, real: canonical(dir) }));
  return folders.filter(({ real }) => inside.startsWith(real + sep))
    .sort((a, b) => b.real.length - a.real.length)[0]?.dir ?? null;
}

export class OpenProjects {
  private readonly dirs = new Map<BrowserWindow, string>();

  /** The folder open in `window`. */
  dirOf(window: BrowserWindow | null): string | null {
    return (window && this.dirs.get(window)) ?? null;
  }

  /** The window that has `path` open: a project folder, or the `.orbital` file in it. */
  windowOf(path: string): BrowserWindow | null {
    const open = this.list();
    const dir = projectFolderIn(path, open.map((entry) => entry.dir));
    return open.find((entry) => entry.dir === dir)?.window ?? null;
  }

  /** The open project `path` is in, the innermost when they nest. */
  around(path: string): string | null {
    return projectFolderAround(path, this.list().map(({ dir }) => dir));
  }

  list(): { dir: string; window: BrowserWindow }[] {
    return [...this.dirs].filter(([window]) => !window.isDestroyed()).map(([window, dir]) => ({ dir, window }));
  }

  /** Gives `dir` to `window`; false, and nothing changes, when another window has it. */
  claim(window: BrowserWindow, dir: string): boolean {
    const owner = this.windowOf(dir);
    if (owner && owner !== window) return false;
    const folder = resolve(dir);
    this.dirs.set(window, isProjectFile(folder) ? dirname(folder) : folder);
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
