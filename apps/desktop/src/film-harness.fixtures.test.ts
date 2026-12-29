/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { copyFile, cp, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => tmpdir() },
  dialog: {},
  shell: {},
  ipcMain: { on: () => {} },
}));

const { compileProject } = await import("./projects");

const fixtureRoot = fileURLToPath(new URL("../../../tests/film-harness/fixtures/", import.meta.url));
const three = fileURLToPath(new URL("../../../node_modules/three/", import.meta.url));
const entries = await readdir(fixtureRoot, { withFileTypes: true });

for (const { name } of entries.filter(item => item.isDirectory())) {
  it(`compiles each ${name} variant without changing the source revision`, async () => {
    const source = join(fixtureRoot, name);
    const dir = await mkdtemp(join(tmpdir(), "film-harness-"));
    try {
      await cp(source, dir, { recursive: true, filter: path => path !== join(source, "variants") });
      const entry = join(dir, "index.tsx");
      if ((await readFile(entry, "utf8")).includes('from "three"')) {
        for (const file of ["build", "package.json"]) {
          await cp(join(three, file), join(dir, "node_modules/three", file), { recursive: true });
        }
      }
      const bundles = new Set<string>();
      for (const variant of await readdir(join(source, "variants"))) {
        const file = join(source, "variants", variant, "index.tsx");
        await copyFile(file, entry);
        const result = await compileProject(dir);
        if (!result.ok) throw new Error(`${name}/${variant}: ${result.error}`);
        expect(await readFile(entry, "utf8")).toBe(await readFile(file, "utf8"));
        expect(bundles.has(result.code), `${variant} compiled to an identical bundle`).toBe(false);
        bundles.add(result.code);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
