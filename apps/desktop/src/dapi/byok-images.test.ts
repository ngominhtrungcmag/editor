/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { png } from "../ai-providers/fixtures";
import { readImages } from "./byok-images";

const spec = { min: 1, max: 2, maxBytes: 1024, maxTotalBytes: 2048, mediaTypes: ["image/png", "image/jpeg"] };
let root: string;
let project: string;
const library = () => ({ kind: "library", projectDir: project, path: null }) as const;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "byok-images-")));
  project = join(root, "project");
  await mkdir(join(project, "sub"), { recursive: true });
  await writeFile(join(project, "a.png"), png);
  await writeFile(join(project, "sub", "b.png"), png);
  await writeFile(join(root, "outside.png"), png);
  await writeFile(join(project, "big.png"), Buffer.concat([png, Buffer.alloc(2000)]));
  await writeFile(join(project, "fake.png"), "not an image");
  await writeFile(join(project, "empty.png"), "");
  await symlink(join(root, "outside.png"), join(project, "link.png"));
  await symlink(root, join(project, "dir-link"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("readImages", () => {
  it("reads project files by relative or absolute path, typed by their bytes", async () => {
    const images = await readImages([{ path: "a.png" }, { path: join(project, "sub", "b.png") }], library(), spec);
    expect(images.map((image) => image.mediaType)).toEqual(["image/png", "image/png"]);
    expect(Buffer.from(images[0]!.bytes)).toEqual(png);
  });

  it("refuses paths outside the project folder, by any route", async () => {
    for (const path of [join(root, "outside.png"), "../outside.png", "link.png", "dir-link/outside.png", "sub/../../outside.png"])
      await expect(readImages([{ path }], library(), spec), path).rejects.toMatchObject({ code: "invalid-input" });
  });

  it("refuses missing, empty, oversize, non-image and non-file inputs, and bad shapes", async () => {
    for (const path of ["nope.png", "empty.png", "big.png", "fake.png", "sub", "a\0.png"])
      await expect(readImages([{ path }], library(), spec), path).rejects.toMatchObject({ code: "invalid-input" });
    for (const value of [undefined, [], [{ path: "a.png" }, { path: "a.png" }, { path: "a.png" }], [{}], [{ path: "a.png", extra: 1 }], ["a.png"], [{ path: 5 }]])
      await expect(readImages(value, library(), spec)).rejects.toMatchObject({ code: "invalid-input" });
  });

  it("with no project open takes an absolute path the caller gave, and nothing relative", async () => {
    const disk = { kind: "disk", path: null } as const;
    await expect(readImages([{ path: join(root, "outside.png") }], disk, spec)).resolves.toHaveLength(1);
    await expect(readImages([{ path: "outside.png" }], disk, spec)).rejects.toMatchObject({ code: "invalid-input" });
  });
});
