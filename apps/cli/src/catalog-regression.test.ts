/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { P2_CATALOG_BLOCKS } from "./catalog-blocks";
import {
  CATALOG_REGRESSION_VERSION,
  MAX_ALLOWED_CHANNEL_DELTA,
  MAX_ALLOWED_MISMATCH_RATIO,
  assertValidThreshold,
  compareRepresentativeBuffers,
  renderCatalogBlockRepresentativeFrame,
  runCatalogVisualRegression,
  type CatalogGoldenFixture,
} from "./catalog-regression";

const GOLDEN_PATH = fileURLToPath(
  new URL("../../../tests/fixtures/catalog/golden-blocks.json", import.meta.url),
);

describe("catalog visual regression (S8-03)", () => {
  it("matches golden representative frames for all 5 P2 catalog blocks", () => {
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as CatalogGoldenFixture;
    expect(golden.version).toBe(CATALOG_REGRESSION_VERSION);
    expect(golden.blocks).toHaveLength(5);

    const report = runCatalogVisualRegression(P2_CATALOG_BLOCKS, golden);
    expect(report.passed).toBe(true);
    expect(report.entries).toHaveLength(5);
    for (const entry of report.entries) {
      expect(entry.passed).toBe(true);
      expect(entry.expected.hash).toBe(entry.actual.hash);
      expect(entry.maxChannelDelta).toBe(0);
      expect(entry.mismatchRatio).toBe(0);
    }
  });

  it("reports failed regression with expected/actual hashes and delta metrics when pixels mutate", () => {
    const block = P2_CATALOG_BLOCKS[0]!;
    const width = 64;
    const height = 36;
    const expected = renderCatalogBlockRepresentativeFrame(block, block.preview?.sampleFrame, {
      width,
      height,
    });
    const actual = new Uint8ClampedArray(expected);

    for (let p = 0; p < 10; p++) {
      const idx = p * 4;
      actual[idx] = Math.min(255, actual[idx]! + 40);
    }

    const entry = compareRepresentativeBuffers(expected, actual, {
      blockId: block.id,
      category: block.category,
      frameIndex: block.preview?.sampleFrame ?? 0,
      width,
      height,
    });

    expect(entry.passed).toBe(false);
    expect(entry.expected.hash).not.toBe(entry.actual.hash);
    expect(entry.maxChannelDelta).toBe(40);
    expect(entry.mismatchedPixels).toBe(10);
    expect(entry.totalPixels).toBe(width * height);
    expect(entry.mismatchRatio).toBeCloseTo(10 / (width * height), 6);

    const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as CatalogGoldenFixture;
    golden.blocks[0]!.hash = "sha256:0000000000000000";
    const report = runCatalogVisualRegression(P2_CATALOG_BLOCKS, golden);
    expect(report.passed).toBe(false);
  });

  it("throws when threshold is negative, non-finite, or looser than policy ceiling", () => {
    expect(() =>
      assertValidThreshold({ maxChannelDelta: MAX_ALLOWED_CHANNEL_DELTA + 1, maxMismatchRatio: 0 }),
    ).toThrow(/maxChannelDelta/);

    expect(() =>
      assertValidThreshold({ maxChannelDelta: 0, maxMismatchRatio: MAX_ALLOWED_MISMATCH_RATIO + 0.01 }),
    ).toThrow(/maxMismatchRatio/);

    expect(() => assertValidThreshold({ maxChannelDelta: -1, maxMismatchRatio: 0 })).toThrow();
    expect(() => assertValidThreshold({ maxChannelDelta: Number.NaN, maxMismatchRatio: 0 })).toThrow();

    const buf = renderCatalogBlockRepresentativeFrame(P2_CATALOG_BLOCKS[0]!);
    expect(() =>
      compareRepresentativeBuffers(
        buf,
        buf,
        { blockId: "lower-third-basic", category: "lower-third", frameIndex: 30, width: 64, height: 36 },
        { maxChannelDelta: 10, maxMismatchRatio: 0.5 },
      ),
    ).toThrow(/maxChannelDelta/);
  });
});
