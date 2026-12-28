/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => tmpdir() },
  dialog: {}, shell: {}, ipcMain: { on: () => {} },
}));

const { compileProject, duplicateProject, findMovedProject, initProject, openProjectFile, readConfig,
  readManifest, renameProject, resolveProject, writeConfig, writeManifest } = await import("./projects");

let root: string, dir: string, file: string;
const document = { version: 2, id: "film-id", name: "Intro", entry: "src/main.tsx", assets: "library.yml",
  settings: { initialized: true }, custom: { keep: true } };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "orbital-document-"));
  dir = join(root, "Film");
  file = join(dir, "Film.orbital");
  await mkdir(join(dir, "src"), { recursive: true });
  await writeFile(join(dir, "src/main.tsx"), 'export const marker = "document-entry";');
  await writeFile(file, JSON.stringify(document));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it("uses the document for open, routing, compilation, settings and linked media", async () => {
  const legacy = JSON.stringify({ projectId: "old", displayName: "old", main: "index.tsx", diffusion: { old: true } });
  await writeFile(join(dir, "package.json"), legacy);
  await writeFile(join(dir, "index.tsx"), 'export const marker = "wrong";');
  for (const opened of [await openProjectFile(null, file), await initProject(null, dir), await resolveProject(dir)]) {
    expect(opened).toMatchObject({ id: document.id, dir, displayName: document.name, entry: document.entry });
  }
  expect(await compileProject(dir)).toMatchObject({ ok: true, code: expect.stringContaining("document-entry") });
  expect(await readConfig(dir)).toEqual(document.settings);
  const manifest = { version: 1, folders: [], assets: [{ source: "assets/scene.mov" }] };
  await writeManifest(dir, manifest);
  expect(await readManifest(dir)).toEqual(manifest);
  expect(await readdir(dir)).toContain("library.yml");
  expect(await readdir(dir)).not.toContain("assets.yml");
  await Promise.all([writeConfig(dir, { first: true }), renameProject(dir, "New name"), writeConfig(dir, { export: { a: {} } })]);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ ...document, name: "New name", settings: { export: { a: {} } } });
  await writeConfig(dir, null);
  expect(await readConfig(dir)).toBeNull();
  expect(await readFile(join(dir, "package.json"), "utf8")).toBe(legacy);
});

it("keeps the project portable through folder renames and gives duplicates a new identity", async () => {
  const target = join(root, "Renamed");
  await rename(dir, target);
  expect(await findMovedProject(dir, document.id)).toMatchObject({ id: document.id, dir: target });
  expect(await initProject(null, target)).toMatchObject({ id: document.id });
  expect(await readdir(target)).not.toContain("package.json");
  const copy = await duplicateProject(target);
  expect(copy.id).not.toBe(document.id);
  expect(copy.displayName).toBe("Intro (Copy)");
  const files = (await readdir(copy.dir)).filter((name) => name.endsWith(".orbital"));
  expect(files).toEqual([`${copy.name}.orbital`]);
  expect(await openProjectFile(null, join(copy.dir, files[0]!))).toMatchObject({ id: copy.id, entry: document.entry });
  expect(JSON.parse(await readFile(join(target, "Film.orbital"), "utf8"))).toEqual(document);
});

it("saves a named copy without moving the original or changing external media links", async () => {
  const target = join(root, "Edits", "Second Cut");
  const manifest = { version: 1, assets: [{ path: "video.mov", source: join(root, "video.mov") }] };
  await writeManifest(dir, manifest);
  const copy = await duplicateProject(dir, target);
  expect(copy).toMatchObject({ dir: target, displayName: "Second Cut", entry: document.entry });
  expect(copy.id).not.toBe(document.id);
  expect(await readManifest(target)).toEqual(manifest);
  expect(await readFile(file, "utf8")).toBe(JSON.stringify(document));
  await expect(duplicateProject(dir, target)).rejects.toThrow(/already exists/);
  await expect(duplicateProject(dir, join(dir, "nested"))).rejects.toThrow(/inside itself/);
  await expect(duplicateProject(dir, join(dir, "..cut"))).rejects.toThrow(/inside itself/);
});

it.skipIf(process.platform === "win32")("refuses a destination inside the project through a linked parent", async () => {
  const alias = join(root, "alias");
  await symlink(dir, alias);
  await expect(duplicateProject(dir, join(alias, "child", "copy"))).rejects.toThrow(/inside itself/);
  expect(await readdir(dir)).not.toContain("child");
});

it("migrates concurrent opens to one stable identity", async () => {
  await rm(file);
  await writeFile(join(dir, "index.tsx"), "export default () => null");
  const results = await Promise.all(Array.from({ length: 6 }, () => initProject(null, dir)));
  const id = JSON.parse(await readFile(file, "utf8")).id;
  expect(results.every((project) => project.id === id)).toBe(true);
  expect(JSON.parse(await readFile(join(dir, "package.json"), "utf8")).projectId).toBe(id);
});

it("preserves an unreadable legacy package when opening a folder", async () => {
  await rm(file);
  const path = join(dir, "package.json");
  await writeFile(path, "{unfinished");
  await writeFile(join(dir, "index.tsx"), "export default () => null");
  await expect(initProject(null, dir)).rejects.toThrow(/package.json/);
  expect(await readFile(path, "utf8")).toBe("{unfinished");
});

it("collects external files with duplicate basenames and keeps the original library intact", async () => {
  const target = join(root, "Collected");
  const a = join(root, "a", "clip.mov"), b = join(root, "b", "clip.mov");
  await mkdir(join(root, "a"));
  await mkdir(join(root, "b"));
  await writeFile(a, "first");
  await writeFile(b, "second");
  const manifest = { version: 1, assets: [{ source: a }, { source: b }, { source: "https://example.com/image.png" }] };
  await writeManifest(dir, manifest);
  const copy = await duplicateProject(dir, target, true);
  const collected = await readManifest(copy.dir) as typeof manifest;
  expect(collected.assets[0]!.source).toMatch(/^assets\//);
  expect(await readFile(join(target, collected.assets[0]!.source), "utf8")).toBe("first");
  expect(await readFile(join(target, collected.assets[1]!.source), "utf8")).toBe("second");
  expect(collected.assets[2]).toEqual(manifest.assets[2]);
  expect(await readManifest(dir)).toEqual(manifest);
});

it("reports missing media without publishing a partial collection", async () => {
  const target = join(root, "Incomplete");
  await writeManifest(dir, { version: 1, assets: [{ source: join(root, "lost.mov") }] });
  await expect(duplicateProject(dir, target, true)).rejects.toThrow(/lost.mov/);
  expect(await readdir(root)).toEqual(["Film"]);
});

it("collects external image sequences into a portable folder and preserves frame names", async () => {
  const frames = join(root, "Frames");
  await mkdir(frames);
  await writeFile(join(frames, "001.png"), "first");
  await writeFile(join(frames, "002.png"), "second");
  const manifest = { version: 1, assets: [{ type: "SEQUENCE", source: frames }] };
  await writeManifest(dir, manifest);
  const copy = await duplicateProject(dir, join(root, "Portable"), true);
  const result = await readManifest(copy.dir) as typeof manifest;
  expect(result.assets[0]!.source).toBe("assets/Collected/Frames");
  expect((await readdir(join(copy.dir, result.assets[0]!.source))).sort()).toEqual(["001.png", "002.png"]);
});

it("refuses to collect an arbitrary directory as media", async () => {
  await writeManifest(dir, { version: 1, assets: [{ source: root }] });
  await expect(duplicateProject(dir, join(root, "Invalid"), true)).rejects.toThrow(/local media file/);
  expect(await readdir(root)).toEqual(["Film"]);
});

it("imports existing identity and export settings once, without moving media", async () => {
  await rm(file);
  const pkg = { projectId: "legacy", displayName: "Earlier", main: "src/main.tsx", diffusion: { export: { main: { format: "mov" } } } };
  await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
  await writeFile(join(dir, "assets.yml"), "version: 1\nassets: []\n");
  await resolveProject(dir);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ version: 2, id: "legacy", name: "Earlier", entry: pkg.main, settings: pkg.diffusion, assets: "assets.yml" });
  expect(await readFile(join(dir, "assets.yml"), "utf8")).toBe("version: 1\nassets: []\n");
});

it("refuses ambiguous project roots and never silently opens another document", async () => {
  const second = join(dir, "Other.orbital");
  await writeFile(second, JSON.stringify({ ...document, id: "different" }));
  await expect(openProjectFile(null, second)).rejects.toThrow(/multiple/i);
  await expect(initProject(null, dir)).rejects.toThrow(/multiple/i);
});

it("keeps a V1 shortcut in the same folder and creates a distinct V2 record", async () => {
  await writeFile(file, JSON.stringify({ version: 1, projectPath: "." }));
  await writeFile(join(dir, "index.tsx"), "export default () => null");
  const project = await openProjectFile(null, file);
  expect(project.id).toBeTruthy();
  expect(JSON.parse(await readFile(file, "utf8")).version).toBe(1);
  expect((await readdir(dir)).filter((name) => name.endsWith(".orbital"))).toHaveLength(2);
  expect(await resolveProject(dir)).toMatchObject({ id: project.id });
});

it.each([{ id: "" }, { name: " " }, { entry: "../outside.ts" }, { entry: "C:\\src\\bad.ts" },
  { entry: "missing.ts" }, { assets: "../other.yml" }, { settings: [] }, { version: 99 }])("rejects invalid records without scaffolding: %j", async (invalid) => {
  const text = JSON.stringify({ ...document, ...invalid });
  await writeFile(file, text);
  await expect(openProjectFile(null, file)).rejects.toThrow();
  await expect(initProject(null, dir)).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe(text);
  expect((await readdir(dir)).sort()).toEqual(["Film.orbital", "src"]);
});

it.skipIf(process.platform === "win32")("rejects linked entry points outside the project", async () => {
  await writeFile(join(root, "other.tsx"), "export default 123");
  await symlink(join(root, "other.tsx"), join(dir, "link.tsx"));
  await writeFile(file, JSON.stringify({ ...document, entry: "link.tsx" }));
  await expect(openProjectFile(null, file)).rejects.toThrow(/outside|leaves/);
});
