import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { recordRenderImport, rendersOf, renderStamp } from "./blender-imports";

it("keeps render versions tied to their workspace even if another film has the same name", async ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "orbital-blender-imports-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, "project");
  const first = join(project, "blender", "silk");
  const other = join(root, "external", "silk");
  const assets = join(project, "assets", "blender");
  mkdirSync(assets, { recursive: true });
  const asset = join(assets, "silk.mov");
  writeFileSync(asset, "original");
  const stamp = renderStamp(asset)!;
  expect(rendersOf(project, first, stamp)).toEqual({ assets: [], current: null });
  await recordRenderImport(project, first, "silk.mov", stamp);
  expect(rendersOf(project, first, stamp)).toEqual({ assets: ["blender/silk.mov"], current: "blender/silk.mov" });
  expect(rendersOf(project, other, stamp)).toEqual({ assets: [], current: null });
  expect(rendersOf(project, first, "later")).toEqual({ assets: ["blender/silk.mov"], current: null });
  writeFileSync(asset, "replacement of a different size");
  expect(rendersOf(project, first, stamp)).toEqual({ assets: [], current: null });
});
