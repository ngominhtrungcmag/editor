/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { WindowState } from "./window-state";

const roots: string[] = [];

function file(name = "open-projects.json"): string {
  const root = mkdtempSync(join(tmpdir(), "window-state-"));
  roots.push(root);
  return join(root, name);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("starts empty when the file is missing or corrupt, and can still save", () => {
  const missing = new WindowState(file());
  expect(missing.list()).toEqual([]);
  missing.remember("/films/a");
  expect(JSON.parse(readFileSync(join(roots[0]!, "open-projects.json"), "utf8"))).toEqual({ projects: [resolve("/films/a")] });

  const corruptPath = file();
  writeFileSync(corruptPath, "{ not json");
  const corrupt = new WindowState(corruptPath);
  expect(corrupt.list()).toEqual([]);
  corrupt.remember("/films/b");
  expect(JSON.parse(readFileSync(corruptPath, "utf8")).projects).toEqual([resolve("/films/b")]);
});

it("keeps least recently used first, without changing order on ensure", () => {
  const path = file();
  const state = new WindowState(path);
  state.remember("/a");
  state.remember("/b");
  expect(state.list()).toEqual([resolve("/a"), resolve("/b")]);
  expect(state.ensure("/a")).toBe(false);
  expect(state.list()).toEqual([resolve("/a"), resolve("/b")]);
  expect(state.remember("/a")).toBe(true);
  expect(state.list()).toEqual([resolve("/b"), resolve("/a")]);
  state.remember("/b");
  expect(state.list()).toEqual([resolve("/a"), resolve("/b")]);
  expect(state.last()).toBe(resolve("/b"));
});

it("forgets projects, leaving no temp file behind", () => {
  const path = file();
  const state = new WindowState(path);
  state.remember("/a");
  state.remember("/b");
  expect(state.forget("/a")).toBe(true);
  expect(state.list()).toEqual([resolve("/b")]);
  expect(state.forget("/missing")).toBe(false);
  expect(readdirSync(join(path, ".."))).toEqual(["open-projects.json"]);
});

it("prefers the last focused editor across restarts even if an agent adds a project", () => {
  const path = file();
  const state = new WindowState(path);
  state.remember("/editor");
  state.ensure("/agent");
  const reopened = new WindowState(path);
  expect(reopened.last()).toBe(resolve("/editor"));
  expect(reopened.list()).toEqual([resolve("/agent"), resolve("/editor")]);
});

it("ignores malformed entries and duplicates in the saved file", () => {
  const path = file();
  const root = join(path, "..");
  writeFileSync(path, JSON.stringify({ projects: ["/a", 3, null, "/b", "/a", " "] }));
  const state = new WindowState(path);
  expect(state.list()).toEqual([resolve("/b"), resolve("/a")]);
  expect(root).toBeTruthy();
});
