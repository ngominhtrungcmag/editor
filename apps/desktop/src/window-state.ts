/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Projects available in the tray, least recently used first, whether or not
// their editor is loaded. Tolerant of a missing or
// damaged file, and written whole beside its final path so a crash leaves the
// previous list instead of half a list.

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { tempPathFor } from "./atomic";

function serialize(dirs: string[]): string {
  return JSON.stringify({ projects: dirs }, null, 2) + "\n";
}

function parse(text: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const projects = (value as { projects?: unknown }).projects;
  if (!Array.isArray(projects)) return [];
  const dirs: string[] = [];
  for (const item of projects) {
    if (typeof item !== "string" || !item.trim()) continue;
    const dir = resolve(item);
    const existing = dirs.indexOf(dir);
    if (existing >= 0) dirs.splice(existing, 1);
    dirs.push(dir);
  }
  return dirs;
}

export class WindowState {
  private readonly path: string;
  private dirs: string[];
  private saved: string;

  constructor(path: string) {
    this.path = path;
    try {
      this.dirs = parse(readFileSync(path, "utf8"));
    } catch {
      this.dirs = [];
    }
    this.saved = serialize(this.dirs);
  }

  list(): string[] {
    return [...this.dirs];
  }

  last(): string | null {
    return this.dirs.at(-1) ?? null;
  }

  /** Adds `dir`, or moves it to the end when it is already there. */
  remember(dir: string): boolean {
    const next = resolve(dir);
    if (this.dirs.at(-1) === next) return false;
    this.dirs = [...this.dirs.filter((item) => item !== next), next];
    this.write();
    return true;
  }

  /** Remembers a background project without replacing the frontmost project. */
  ensure(dir: string): boolean {
    const next = resolve(dir);
    if (this.dirs.includes(next)) return false;
    if (this.dirs.length) this.dirs.splice(this.dirs.length - 1, 0, next);
    else this.dirs.push(next);
    this.write();
    return true;
  }

  forget(dir: string): boolean {
    const next = resolve(dir);
    const kept = this.dirs.filter((item) => item !== next);
    if (kept.length === this.dirs.length) return false;
    this.dirs = kept;
    this.write();
    return true;
  }

  private write(): void {
    const text = serialize(this.dirs);
    if (text === this.saved) return;
    const temp = tempPathFor(this.path);
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(temp, text, { encoding: "utf8", flag: "wx" });
      renameSync(temp, this.path);
      this.saved = text;
    } catch (error) {
      try {
        unlinkSync(temp);
      } catch {
        // The temp file may not have been created.
      }
      console.warn("[windows] could not save open projects:", error);
    }
  }
}
