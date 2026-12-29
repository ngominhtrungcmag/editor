/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { sourceRevision } from "./source";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

async function project() {
  const dir = await mkdtemp(join(tmpdir(), "production-source-"));
  dirs.push(dir);
  await mkdir(join(dir, "project"));
  await mkdir(join(dir, "external"));
  return { dir, root: join(dir, "project"), external: join(dir, "external") };
}

it.skipIf(process.platform === "win32")("hashes real paths, file links and link changes without walking outside folders or following loops", async () => {
  const { dir, root, external } = await project();
  await writeFile(join(external, "asset.png"), "first");
  await writeFile(join(root, "scene.tsx"), "first");
  await symlink(root, join(dir, "alias"));
  await symlink(".", join(root, "loop"));
  await symlink("missing.png", join(root, "broken"));
  await symlink(external, join(root, "directory"));
  await symlink(join(external, "asset.png"), join(root, "asset.png"));
  const initial = await sourceRevision(root);
  expect(await sourceRevision(join(dir, "alias"))).toEqual(initial);
  await writeFile(join(external, "untracked"), "ignored");
  expect((await sourceRevision(root)).hash).toBe(initial.hash);
  await writeFile(join(external, "asset.png"), "second");
  expect((await sourceRevision(root)).hash).not.toBe(initial.hash);
});

it("includes source under export folders and media listed by its actual manifest source", async () => {
  const { root } = await project();
  await mkdir(join(root, "exports"));
  await writeFile(join(root, "exports", "scene.tsx"), "first");
  await writeFile(join(root, "assets.yml"), "assets:\n  - path: Library/Output.mp4\n    source: ./exports/output.mp4\n");
  const initial = await sourceRevision(root);
  await writeFile(join(root, "exports", "unlisted.mp4"), "ignored");
  expect((await sourceRevision(root)).hash).toBe(initial.hash);
  await writeFile(join(root, "exports", "output.mp4"), "linked");
  const withAsset = await sourceRevision(root);
  expect(withAsset.hash).not.toBe(initial.hash);
  expect(withAsset.files).toContain(join("exports", "scene.tsx"));
  expect(withAsset.files).not.toContain("./exports/output.mp4");
});
