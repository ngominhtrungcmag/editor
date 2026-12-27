/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { NoteStore } from "./notes";

let temp: string, main: string, tree: string, store: NoteStore;

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "notes-"));
  main = join(temp, "main");
  tree = join(temp, "tree");
  mkdirSync(join(main, ".git", "worktrees", "tree"), { recursive: true });
  mkdirSync(join(main, "ep"), { recursive: true });
  mkdirSync(join(tree, "ep"), { recursive: true });
  writeFileSync(join(tree, ".git"), `gitdir: ${join(main, ".git", "worktrees", "tree")}\n`);
  for (const dir of [main, tree]) writeFileSync(join(dir, "ep", "motion.tsx"), "export const a = 1");
  store = new NoteStore(join(temp, "data", "notes.sqlite"));
});
afterEach(() => {
  store.close();
  rmSync(temp, { recursive: true });
});

const save = (key: string, text: string, files?: string[]) => store.run({ operation: "save", dir: join(main, "ep"), key, text, files });

it("shares a note across worktrees and reopens, and flags it once its file differs", async () => {
  await save("motion", "Chuyển động: a() mở cảnh", ["motion.tsx"]);
  store.close();
  const find = () => store.run({ operation: "find", dir: tree, query: "chuyen dong" });
  expect((await find()).notes).toMatchObject([{ key: "motion", files: [join("ep", "motion.tsx")], stale: [] }]);
  writeFileSync(join(tree, "ep", "motion.tsx"), "export const a = 2");
  expect((await find()).notes[0]!.stale).toEqual([join("ep", "motion.tsx")]);
});

it("replaces by key, lists without text, removes, and keeps other projects out", async () => {
  await save("k", "old");
  await save("k", "new");
  const { notes } = await store.run({ operation: "find", dir: main });
  expect(notes).toMatchObject([{ key: "k" }]);
  expect(notes[0]).not.toHaveProperty("text");
  expect((await store.run({ operation: "find", dir: main, query: "new" })).notes[0]!.text).toBe("new");
  mkdirSync(join(temp, "other"));
  expect((await store.run({ operation: "find", dir: join(temp, "other") })).notes).toEqual([]);
  await store.run({ operation: "remove", dir: main, key: "k" });
  await expect(store.run({ operation: "remove", dir: main, key: "k" })).rejects.toThrow("No note");
});

it("takes any query as words and refuses files that do not exist", async () => {
  await save("k", "camera rig");
  expect((await store.run({ operation: "find", dir: main, query: '"camera" AND (NOT * rig:' })).notes).toHaveLength(1);
  expect((await store.run({ operation: "find", dir: main, query: "***" })).notes).toEqual([]);
  await expect(save("x", "y", ["missing.ts"])).rejects.toThrow("No file at");
});
