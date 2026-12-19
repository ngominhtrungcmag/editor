/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => tmpdir() },
  dialog: {},
  shell: {},
  ipcMain: { on: () => {} },
}));

const { compileProject } = await import("./projects");

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "project-compile-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it("binds both JSX import names to the host runtime without project dependencies", async () => {
  await writeFile(join(dir, "index.tsx"), `
    import { Rect as LegacyRect } from "@diffusionstudio/jsx";
    import { Rect } from "@orbital/jsx";
    export default () => LegacyRect === Rect && typeof Rect === "function";
  `);
  const result = await compileProject(dir);
  if (!result.ok) throw new Error(JSON.stringify(result));

  const Rect = vi.fn();
  const require = vi.fn((id: string) => {
    if (id === "@diffusionstudio/jsx" || id === "@orbital/jsx") return { Rect };
    throw new Error(`Unexpected external module: ${id}`);
  });
  const module = { exports: {} };
  new Function("require", "module", result.code)(require, module);
  expect(require).toHaveBeenCalledWith("@diffusionstudio/jsx");
  expect(require).toHaveBeenCalledWith("@orbital/jsx");
  expect((module.exports as { default: () => boolean }).default()).toBe(true);
});

it("compiles the latest content of a changed dependency", async () => {
  await writeFile(join(dir, "index.tsx"), 'export { revision } from "./scene";');
  const scene = join(dir, "scene.tsx");

  await writeFile(scene, 'export const revision = "first draft";');
  expect(await compileProject(dir)).toMatchObject({ ok: true, code: expect.stringContaining("first draft") });

  await writeFile(scene, 'export const revision = "five second intro";');
  const result = await compileProject(dir);
  expect(result).toMatchObject({ ok: true, code: expect.stringContaining("five second intro") });
  if (result.ok) expect(result.code).not.toContain("first draft");
});

it("re-runs project Babel plugins when source text stays the same", async () => {
  await writeFile(join(dir, "index.tsx"), 'export const revision = "source";');
  await writeFile(join(dir, "babel.config.cjs"), `
    const { readFileSync } = require("node:fs");
    const { join } = require("node:path");
    module.exports = { plugins: [() => ({ visitor: {
      StringLiteral(path) {
        if (path.node.value === "source") {
          path.node.value = readFileSync(join(__dirname, "revision.txt"), "utf8");
        }
      }
    } })] };
  `);
  const marker = join(dir, "revision.txt");

  await writeFile(marker, "first output");
  expect(await compileProject(dir)).toMatchObject({ ok: true, code: expect.stringContaining("first output") });

  await writeFile(marker, "second output");
  expect(await compileProject(dir)).toMatchObject({ ok: true, code: expect.stringContaining("second output") });
});
