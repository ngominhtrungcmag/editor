/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A new project is a draft: made without asking, in the app's own folder,
// named after its id — until it is saved, which moves it where the user said
// and names it after the folder they chose.

import { tmpdir } from "node:os";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let userData = "";

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getVersion: () => "0.216.4-beta.1",
    getPath: (name: string) => (name === "userData" ? userData : tmpdir()),
  },
  dialog: {},
  shell: {},
  ipcMain: { on: () => { } },
}));

const { createProject, draftsRoot, duplicateProject, moveProject, readManifest, saveProject, writeManifest } =
  await import("./projects");

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "drafts-test-"));
  userData = join(root, "userData");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("drafts", () => {
  it("creates a draft in the drafts folder, named after its id", async () => {
    const project = await createProject();
    expect(project.draft).toBe(true);
    expect(project.dir).toBe(join(draftsRoot(), project.id));
    expect(project.name).toBe(project.id);
    expect(project.displayName).toBe("Untitled");
    expect(project.entry).toBe("index.tsx");
  });

  it("duplicates a draft as a draft with an id of its own", async () => {
    const source = await createProject();
    const copy = await duplicateProject(source.dir);
    expect(copy.draft).toBe(true);
    expect(copy.id).not.toBe(source.id);
    expect(copy.dir).toBe(join(draftsRoot(), copy.id));
  });

  it("saves a draft as an independent document while keeping the draft openable", async () => {
    const draft = await createProject();
    const target = join(root, "First edit");
    const copy = await duplicateProject(draft.dir, target);
    expect(copy).toMatchObject({ draft: false, dir: target, displayName: "First edit" });
    expect(copy.id).not.toBe(draft.id);
    expect(await readdir(target)).toContain("First edit.orbital");
    expect(await readdir(draftsRoot())).toEqual([draft.id]);
  });

  it("saves a draft by moving it and naming it after the folder", async () => {
    const draft = await createProject();
    const target = join(root, "Saved", "My Ad");

    const saved = await saveProject(draft.dir, target);
    expect(saved).toMatchObject({ id: draft.id, dir: target, name: "My Ad", displayName: "My Ad", draft: false });
    expect(await readdir(draftsRoot())).toEqual([]);
    const pkg = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
    expect(pkg.projectId).toBe(draft.id);
    expect(JSON.parse(await readFile(join(target, "My Ad.orbital"), "utf8"))).toMatchObject({ version: 2, id: draft.id, name: "My Ad" });
  });

  it("lands a write asked for before the save in the saved folder", async () => {
    const draft = await createProject();
    const target = join(root, "My Ad");

    const manifest = { version: 1, folders: [], assets: [{ id: "a" }] };
    const writing = writeManifest(draft.dir, manifest);
    await saveProject(draft.dir, target);
    await writing;
    expect(await readManifest(target)).toEqual(manifest);
    expect(await readdir(draftsRoot())).toEqual([]);
  });

  it("keeps the draft in place if its document cannot be created", async () => {
    const draft = await createProject();
    const target = join(root, "Film");
    await writeFile(join(draft.dir, "broken.orbital"), "{");
    await expect(saveProject(draft.dir, target)).rejects.toThrow(/invalid JSON/);
    expect(await readdir(draftsRoot())).toEqual([draft.id]);
    expect(await readdir(root)).not.toContain("Film");
  });

  it("refuses a folder that exists, and a project that is not a draft", async () => {
    const draft = await createProject();
    const taken = join(root, "taken");
    await mkdir(taken);
    await expect(saveProject(draft.dir, taken)).rejects.toThrow(/already exists/);

    const saved = await saveProject(draft.dir, join(root, "saved"));
    await expect(saveProject(saved.dir, join(root, "again"))).rejects.toThrow(/saved already/);
  });

  it("moves a saved project, keeping its name, and refuses to move a draft", async () => {
    const draft = await createProject();
    await expect(moveProject(draft.dir, join(root, "elsewhere"))).rejects.toThrow(/Save the draft/);

    const saved = await saveProject(draft.dir, join(root, "My Ad"));
    const target = join(root, "Archive", "Ad Folder");
    const moved = await moveProject(saved.dir, target);
    expect(moved).toMatchObject({ id: draft.id, dir: target, name: "Ad Folder", displayName: "My Ad", draft: false });
    expect(await readdir(root)).not.toContain("My Ad");
    expect(JSON.parse(await readFile(join(target, "My Ad.orbital"), "utf8"))).toMatchObject({ version: 2, id: draft.id, name: "My Ad" });
    expect((await readdir(target)).filter((file) => file.endsWith(".orbital"))).toEqual(["My Ad.orbital"]);
  });
});
