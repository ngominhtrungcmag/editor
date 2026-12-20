/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { P2_CATALOG_BLOCKS, P2_CATALOG_CATEGORIES } from "./catalog-blocks";
import { addRegistryBlock, searchRegistry } from "./registry";

describe("P2 catalog blocks (S8-01)", () => {
  it("covers all 5 P2 categories in searchRegistry()", () => {
    const blocks = searchRegistry();
    const categories = new Set(blocks.map((b) => b.category));
    for (const cat of P2_CATALOG_CATEGORIES) {
      expect(categories.has(cat)).toBe(true);
    }
    expect(blocks).toHaveLength(5);
  });

  it("provides standalone source + preview files, defaultProps, preview, and fixtureRender with no wall-clock/random calls", () => {
    for (const block of P2_CATALOG_BLOCKS) {
      expect(block.files.some((f) => f.relativePath === `${block.id}.tsx`)).toBe(true);
      expect(block.files.some((f) => f.relativePath === `${block.id}.preview.tsx`)).toBe(true);
      expect(Object.keys(block.defaultProps).length).toBeGreaterThan(0);

      expect(block.preview).toBeDefined();
      expect(block.preview!.width).toBeGreaterThan(0);
      expect(block.preview!.height).toBeGreaterThan(0);
      expect(block.preview!.fps).toBeGreaterThan(0);
      expect(block.preview!.durationInFrames).toBeGreaterThan(0);
      expect(block.preview!.sampleFrame).toBeGreaterThanOrEqual(0);
      expect(block.preview!.sampleFrame).toBeLessThan(block.preview!.durationInFrames);

      expect(block.fixtureRender).toBeDefined();
      expect(block.fixtureRender!.compositionId.length).toBeGreaterThan(0);
      expect(block.fixtureRender!.representativeFrames.length).toBeGreaterThan(0);
      expect(block.fixtureRender!.width).toBeGreaterThan(0);
      expect(block.fixtureRender!.height).toBeGreaterThan(0);

      for (const file of block.files) {
        expect(file.content).toContain("@orbital/jsx");
        expect(file.content).not.toMatch(/registry/i);
        expect(file.content).not.toMatch(/\bDate\.now\s*\(/);
        expect(file.content).not.toMatch(/\bMath\.random\s*\(/);
      }
    }
  });

  it("installs all 5 P2 catalog blocks cleanly into a temp project via addRegistryBlock", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-p2-catalog-"));
    try {
      for (const block of P2_CATALOG_BLOCKS) {
        const res = await addRegistryBlock(block.id, dir);
        expect(res.standalone).toBe(true);
        expect(res.copiedFiles).toHaveLength(2);
        const componentPath = join(dir, "src", "blocks", `${block.id}.tsx`);
        const previewPath = join(dir, "src", "blocks", `${block.id}.preview.tsx`);
        expect(existsSync(componentPath)).toBe(true);
        expect(existsSync(previewPath)).toBe(true);
        expect(readFileSync(previewPath, "utf8")).toContain(`./${block.id}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
