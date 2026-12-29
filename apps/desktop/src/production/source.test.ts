/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { sourceRevision } from "./source";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => "0.0.0" },
  dialog: {},
  shell: {},
  ipcMain: { on: () => {} },
}));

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

it.skipIf(process.platform === "win32")("hashes every file the app's bundle reads and the manifest the project file names", async () => {
  const { root, external } = await project();
  for (const dir of [".orbital", ".diffusion", "node_modules/dep"]) await mkdir(join(root, dir), { recursive: true });
  const inputs = [join(external, "outside.ts"), join(external, "linked.ts"), join(root, ".orbital", "gen.ts"), join(root, ".diffusion", "tmp.ts"), join(root, "node_modules/dep", "index.js")];
  for (const [index, path] of inputs.entries()) await writeFile(path, `export const v${index} = 1;`);
  await symlink(external, join(root, "shared"));
  await writeFile(join(root, "index.ts"), ["../external/outside", "./shared/linked", "./.orbital/gen", "./.diffusion/tmp", "dep"]
    .map((from, index) => `export { v${index} } from "${from}";`).join("\n"));
  await writeFile(join(root, "film.orbital"), JSON.stringify({ version: 2, id: "film", name: "film", entry: "index.ts", assets: "library.yml" }));
  await writeFile(join(external, "picture.png"), "first");
  await writeFile(join(root, "library.yml"), "assets:\n  - path: a.png\n    source: ../external/picture.png\n");
  let last = (await sourceRevision(root)).hash;
  expect((await sourceRevision(root)).hash).toBe(last);
  for (const path of [...inputs, join(external, "picture.png")]) {
    await writeFile(path, (await readFile(path, "utf8")) + " // changed");
    const next = (await sourceRevision(root)).hash;
    expect(next, path).not.toBe(last);
    last = next;
  }
});

it("still hashes a project that does not compile, and sees it start to compile", async () => {
  const { root, external } = await project();
  await writeFile(join(root, "index.ts"), 'export * from "../external/later";');
  const broken = await sourceRevision(root);
  expect(await sourceRevision(root)).toEqual(broken);
  await writeFile(join(external, "later.ts"), "export const a = 1;");
  expect((await sourceRevision(root)).hash).not.toBe(broken.hash);
});

it("ignores what the app writes in a project's records, not what decides the picture", async () => {
  const { root } = await project();
  await writeFile(join(root, "index.tsx"), "export default 1;\n");
  const document = { version: 2, id: "a", name: "Film", entry: "index.tsx", assets: "assets.yml", settings: {} };
  const record = { name: "film", main: "index.tsx", dependencies: { three: "1" } };
  const save = async (doc: object, pkg: object) => {
    await writeFile(join(root, "project.orbital"), JSON.stringify(doc));
    await writeFile(join(root, "package.json"), JSON.stringify(pkg));
    return (await sourceRevision(root)).hash;
  };
  const initial = await save(document, record);
  expect(await save({ ...document, name: "Renamed", settings: { export: { intro: { format: "mp4" } } } }, { ...record, projectId: "x", displayName: "Renamed", scripts: {}, diffusion: { initialized: true } })).toBe(initial);
  expect(await save({ ...document, assets: "other.yml" }, record)).not.toBe(initial);
  expect(await save(document, { ...record, dependencies: { three: "2" } })).not.toBe(initial);
  await writeFile(join(root, "index.tsx"), "import record from './package.json'; export default record.displayName;\n");
  const drawn = await save(document, record);
  expect(await save(document, { ...record, displayName: "Drawn" })).not.toBe(drawn);
});

it("ignores where the editor is looking, not a prop that may draw", async () => {
  const { root } = await project();
  const save = async (scene: string) => {
    await writeFile(join(root, "index.tsx"), `const n = 1; const Box = (p) => <rect {...p} />; export default () => <stage id="s"${scene}</scene></stage>;\n`);
    return (await sourceRevision(root)).hash;
  };
  const initial = await save(' ><scene id="a" active><rect id="r" /><Box id="b" />');
  expect(await save(' camera={[1, 0, 0, 1, -20.5, 3]} ><scene id="a" active timeline={[42.8, -0.19, 85]} playhead="2s"><rect id="r" selected clipHeight={40} expanded /><Box id="b" />')).toBe(initial);
  for (const other of ['<rect id="r" /><Box id="b" selected />', '<rect id="r" clipHeight={n} /><Box id="b" />', '<rect id="r" camera={[1]} /><Box id="b" />', '<rect id="r" x={1} /><Box id="b" />']) {
    expect(await save(` ><scene id="a" active>${other}`)).not.toBe(initial);
  }
  expect(await save(' ><scene id="a"><rect id="r" /><Box id="b" />')).not.toBe(initial);
});
