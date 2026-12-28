/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What `open` writes into a folder, and what it refuses: the promise the
// tool reference makes is that a folder opened from anywhere on disk stays
// the user's, gaining an entry and the record and nothing else.

import { tmpdir } from "node:os";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => tmpdir() },
  dialog: {},
  shell: {},
  ipcMain: { on: () => { } },
}));

const { getProject, initProject, openProjectFile } = await import("./projects");

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "init-test-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("initProject", () => {
  it("turns a missing folder into a project with an entry and a record, nothing else", async () => {
    const dir = join(root, "fresh");
    const project = await initProject(null, dir);
    expect(project.id).toMatch(/^[\w-]{21}$/);
    expect(project.name).toBe("fresh");
    expect(project.entry).toBe("index.tsx");
    expect((await readdir(dir)).sort()).toEqual(["fresh.orbital", "index.tsx", "package.json"]);
    expect(await readdir(root)).toEqual(["fresh"]);
    expect(JSON.parse(await readFile(join(dir, "fresh.orbital"), "utf8"))).toEqual({
      version: 2, id: project.id, name: "fresh", entry: "index.tsx", assets: "assets.yml", settings: {},
    });
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    expect(pkg).toMatchObject({ projectId: project.id, displayName: "fresh", main: "index.tsx" });
  });

  it("leaves a folder that is already a project untouched", async () => {
    const dir = join(root, "kept");
    await initProject(null, dir);
    const before = await readFile(join(dir, "package.json"), "utf8");
    await writeFile(join(dir, "notes.txt"), "mine");
    const again = await initProject(null, dir);
    expect(again.id).toBe(JSON.parse(before).projectId);
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(before);
    expect((await readdir(dir)).sort()).toEqual(["index.tsx", "kept.orbital", "notes.txt", "package.json"]);
    expect(JSON.parse(await readFile(join(dir, "kept.orbital"), "utf8")).id).toBe(again.id);
  });

  it("keeps what a package.json already says and only adds the record fields", async () => {
    const dir = join(root, "partial");
    await mkdir(dir);
    await writeFile(join(dir, "main.tsx"), "export default () => <stage />;\n");
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "partial", main: "main.tsx", scripts: { build: "x" } }, null, 2) + "\n");
    const project = await initProject(null, dir);
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    expect(pkg.name).toBe("partial");
    expect(pkg.main).toBe("main.tsx");
    expect(pkg.scripts).toEqual({ build: "x" });
    expect(pkg.projectId).toBe(project.id);
    expect((await readdir(dir)).sort()).toEqual(["main.tsx", "package.json", "partial.orbital"]);
  });

  it("gives a JavaScript project an identity without adding a package.json", async () => {
    const dir = join(root, "js");
    await mkdir(dir);
    await writeFile(join(dir, "index.jsx"), "export default () => null;\n");
    const project = await initProject(null, dir);
    expect(project.id).toBeTruthy();
    expect((await readdir(dir)).sort()).toEqual(["index.jsx", "js.orbital"]);
    expect(JSON.parse(await readFile(join(dir, "js.orbital"), "utf8")).entry).toBe("index.jsx");
  });

  it("does not overwrite an existing sibling project descriptor", async () => {
    const dir = join(root, "preserved");
    await writeFile(join(root, "preserved.orbital"), '{"version":1,"projectPath":"custom"}\n');

    await initProject(null, dir);

    expect(await readFile(join(root, "preserved.orbital"), "utf8")).toBe(
      '{"version":1,"projectPath":"custom"}\n',
    );
  });

  it("opens the project named by a descriptor and rejects a missing target", async () => {
    const dir = join(root, "linked");
    await initProject(null, dir);
    const descriptor = join(root, "linked.orbital");
    await writeFile(descriptor, JSON.stringify({ version: 1, projectPath: "linked" }));

    expect(await openProjectFile(null, descriptor)).toMatchObject({ dir });
    expect(await initProject(null, descriptor)).toMatchObject({ dir });

    await rm(dir, { recursive: true, force: true });
    await expect(openProjectFile(null, descriptor)).rejects.toThrow(/project folder not found/);
  });

  it("migrates a project opened from Recent while keeping metadata lookups read-only", async () => {
    const dir = join(root, "recent");
    await mkdir(dir);
    await writeFile(join(dir, "index.tsx"), "export default () => null");
    await getProject(dir);
    expect(await readdir(root)).toEqual(["recent"]);
    await getProject(dir, true);
    expect(await readdir(dir)).toContain("recent.orbital");
  });

  it("never turns a missing project file into a folder when opened via the CLI", async () => {
    await expect(initProject(null, join(root, "missing.orbital"))).rejects.toThrow(/could not be read/);
    expect(await readdir(root)).toEqual([]);
  });

  it("reports a missing descriptor clearly", async () => {
    await expect(openProjectFile(null, join(root, "missing.orbital"))).rejects.toThrow(
      /project file could not be read/,
    );
  });

  it("never scaffolds an unrelated directory named by a descriptor", async () => {
    const file = join(root, "example.orbital");
    const dir = join(root, "unrelated");
    await mkdir(dir);
    await writeFile(file, JSON.stringify({ version: 1, projectPath: "unrelated" }));
    await expect(openProjectFile(null, file)).rejects.toThrow(/entry/i);
    expect(await readdir(dir)).toEqual([]);
  });

  it("preserves an old shortcut when migrating its target in place", async () => {
    const file = join(root, "shortcut.orbital");
    const dir = join(root, "film");
    await mkdir(dir);
    await writeFile(join(dir, "index.jsx"), "export default () => null");
    await writeFile(file, JSON.stringify({ version: 1, projectPath: dir }));
    expect(await openProjectFile(null, file)).toMatchObject({ dir, entry: "index.jsx" });
    expect(await readdir(root)).not.toContain("film.orbital");
    expect(await readdir(dir)).toContain("film.orbital");
    expect(await readFile(file, "utf8")).toBe(JSON.stringify({ version: 1, projectPath: dir }));
  });

  it("refuses a relative path and a path that is a file", async () => {
    await expect(initProject(null, "relative/project")).rejects.toThrow(/absolute path/);
    const file = join(root, "a-file");
    await writeFile(file, "");
    await expect(initProject(null, file)).rejects.toThrow(/not a folder/);
    expect(await readFile(file, "utf8")).toBe("");
  });
});
