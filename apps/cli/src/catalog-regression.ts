/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash } from "node:crypto";
import type { RegistryBlockMetadata } from "./registry";

export const CATALOG_REGRESSION_VERSION = 1 as const;

export type VisualThreshold = {
  maxChannelDelta: number;
  maxMismatchRatio: number;
};

export const DEFAULT_VISUAL_THRESHOLD: Readonly<VisualThreshold> = Object.freeze({
  maxChannelDelta: 0,
  maxMismatchRatio: 0,
});

export const MAX_ALLOWED_CHANNEL_DELTA = 2;
export const MAX_ALLOWED_MISMATCH_RATIO = 0.005;

export type CatalogGoldenBlockRecord = {
  blockId: string;
  category: string;
  frameIndex: number;
  width: number;
  height: number;
  hash: string;
};

export type CatalogGoldenFixture = {
  version: typeof CATALOG_REGRESSION_VERSION;
  blocks: CatalogGoldenBlockRecord[];
};

export type CatalogRegressionEntry = {
  blockId: string;
  category: string;
  frameIndex: number;
  width: number;
  height: number;
  expected: { hash: string };
  actual: { hash: string };
  maxChannelDelta: number;
  mismatchedPixels: number;
  totalPixels: number;
  mismatchRatio: number;
  passed: boolean;
};

export type CatalogRegressionReport = {
  version: typeof CATALOG_REGRESSION_VERSION;
  passed: boolean;
  threshold: VisualThreshold;
  entries: CatalogRegressionEntry[];
};

/**
 * Validates visual regression tolerances against strict policy ceilings so
 * mismatches cannot be silently suppressed by loosening thresholds.
 */
export function assertValidThreshold(threshold: VisualThreshold): VisualThreshold {
  const { maxChannelDelta, maxMismatchRatio } = threshold;
  if (
    !Number.isFinite(maxChannelDelta)
    || maxChannelDelta < 0
    || maxChannelDelta > MAX_ALLOWED_CHANNEL_DELTA
  ) {
    throw new Error(
      `Invalid maxChannelDelta (${String(maxChannelDelta)}): must be in [0, ${MAX_ALLOWED_CHANNEL_DELTA}].`,
    );
  }
  if (
    !Number.isFinite(maxMismatchRatio)
    || maxMismatchRatio < 0
    || maxMismatchRatio > MAX_ALLOWED_MISMATCH_RATIO
  ) {
    throw new Error(
      `Invalid maxMismatchRatio (${String(maxMismatchRatio)}): must be in [0, ${MAX_ALLOWED_MISMATCH_RATIO}].`,
    );
  }
  return { maxChannelDelta, maxMismatchRatio };
}

/** Computes a deterministic `sha256:...` digest for an RGBA pixel buffer. */
export function hashRgbaBuffer(buffer: Uint8ClampedArray): string {
  return `sha256:${createHash("sha256").update(buffer).digest("hex")}`;
}

function fillRect(
  buf: Uint8ClampedArray,
  bufWidth: number,
  bufHeight: number,
  x: number,
  y: number,
  w: number,
  h: number,
  rgba: [number, number, number, number],
): void {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(bufWidth, Math.ceil(x + w));
  const y1 = Math.min(bufHeight, Math.ceil(y + h));

  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const idx = (py * bufWidth + px) * 4;
      buf[idx] = rgba[0];
      buf[idx + 1] = rgba[1];
      buf[idx + 2] = rgba[2];
      buf[idx + 3] = rgba[3];
    }
  }
}

/**
 * Renders a deterministic, frame-driven software RGBA representative frame for
 * a catalog block so visual regressions can be detected without a browser.
 */
export function renderCatalogBlockRepresentativeFrame(
  block: RegistryBlockMetadata,
  frameIndex?: number,
  size?: { width: number; height: number },
): Uint8ClampedArray {
  const width = size?.width ?? 64;
  const height = size?.height ?? 36;
  const frame = frameIndex ?? block.preview?.sampleFrame ?? 0;

  const buf = new Uint8ClampedArray(width * height * 4);
  // Backdrop: #0F172A
  fillRect(buf, width, height, 0, 0, width, height, [15, 23, 42, 255]);

  const accent: [number, number, number, number] = [110, 86, 207, 255]; // #6E56CF
  const primaryText: [number, number, number, number] = [248, 250, 252, 255]; // #F8FAFC
  const secondaryText: [number, number, number, number] = [203, 213, 225, 255]; // #CBD5E1
  const surface: [number, number, number, number] = [30, 41, 59, 255]; // #1E293B

  switch (block.category) {
    case "lower-third": {
      const progress = Math.min(1, Math.max(0.2, frame / 12));
      const barW = Math.round(width * 0.45 * progress);
      fillRect(buf, width, height, 6, Math.round(height * 0.68), 2, 7, accent);
      fillRect(buf, width, height, 10, Math.round(height * 0.68), barW, 3, primaryText);
      fillRect(buf, width, height, 10, Math.round(height * 0.68) + 4, Math.round(barW * 0.7), 2, secondaryText);
      break;
    }
    case "title-card": {
      const progress = Math.min(1, Math.max(0.2, frame / 15));
      const ruleW = Math.round(width * 0.16 * progress);
      fillRect(buf, width, height, 8, Math.round(height * 0.34), ruleW, 2, accent);
      fillRect(buf, width, height, 8, Math.round(height * 0.44), Math.round(width * 0.62 * progress), 4, primaryText);
      fillRect(buf, width, height, 8, Math.round(height * 0.6), Math.round(width * 0.38 * progress), 2, secondaryText);
      break;
    }
    case "captions": {
      const activeIdx = Math.floor(Math.max(0, frame) / 30) % 4;
      fillRect(buf, width, height, 6, Math.round(height * 0.72), width - 12, 7, surface);
      for (let i = 0; i < 4; i++) {
        const wordColor = i === activeIdx ? accent : primaryText;
        fillRect(buf, width, height, 10 + i * 12, Math.round(height * 0.76), 9, 3, wordColor);
      }
      break;
    }
    case "transition": {
      const progress = Math.min(1, Math.max(0, frame / 30));
      const wipeW = Math.round(width * progress);
      fillRect(buf, width, height, 0, 0, wipeW, height, accent);
      break;
    }
    case "chart": {
      const values = [42, 68, 84, 96];
      const progress = Math.min(1, Math.max(0.2, frame / 36));
      for (let i = 0; i < values.length; i++) {
        const barH = Math.max(2, Math.round((values[i]! / 100) * (height * 0.6) * progress));
        const bx = 10 + i * 12;
        const by = height - 6 - barH;
        fillRect(buf, width, height, bx, by, 7, barH, accent);
        fillRect(buf, width, height, bx, height - 4, 7, 2, secondaryText);
      }
      break;
    }
    case "overlay": {
      fillRect(buf, width, height, Math.round(width * 0.3), Math.round(height * 0.3), Math.round(width * 0.4), Math.round(height * 0.4), accent);
      break;
    }
  }

  return buf;
}

/** Compares expected and actual RGBA representative buffers under validated strict thresholds. */
export function compareRepresentativeBuffers(
  expected: Uint8ClampedArray,
  actual: Uint8ClampedArray,
  meta: {
    blockId: string;
    category: string;
    frameIndex: number;
    width: number;
    height: number;
  },
  threshold: VisualThreshold = DEFAULT_VISUAL_THRESHOLD,
): CatalogRegressionEntry {
  const effectiveThreshold = assertValidThreshold(threshold);
  const expectedHash = hashRgbaBuffer(expected);
  const actualHash = hashRgbaBuffer(actual);
  const totalPixels = meta.width * meta.height;

  if (expected.length !== actual.length) {
    return {
      ...meta,
      expected: { hash: expectedHash },
      actual: { hash: actualHash },
      maxChannelDelta: 255,
      mismatchedPixels: totalPixels,
      totalPixels,
      mismatchRatio: 1,
      passed: false,
    };
  }

  let maxChannelDelta = 0;
  let mismatchedPixels = 0;
  const pixelCount = Math.floor(expected.length / 4);

  for (let i = 0; i < pixelCount; i++) {
    const base = i * 4;
    const dr = Math.abs(expected[base]! - actual[base]!);
    const dg = Math.abs(expected[base + 1]! - actual[base + 1]!);
    const db = Math.abs(expected[base + 2]! - actual[base + 2]!);
    const da = Math.abs(expected[base + 3]! - actual[base + 3]!);
    const delta = Math.max(dr, dg, db, da);
    if (delta > maxChannelDelta) {
      maxChannelDelta = delta;
    }
    if (delta > effectiveThreshold.maxChannelDelta) {
      mismatchedPixels += 1;
    }
  }

  const mismatchRatio = totalPixels === 0 ? 0 : mismatchedPixels / totalPixels;
  const passed =
    maxChannelDelta <= effectiveThreshold.maxChannelDelta
    && mismatchRatio <= effectiveThreshold.maxMismatchRatio;

  return {
    ...meta,
    expected: { hash: expectedHash },
    actual: { hash: actualHash },
    maxChannelDelta,
    mismatchedPixels,
    totalPixels,
    mismatchRatio,
    passed,
  };
}

/**
 * Runs visual regression across all catalog blocks against `golden` records,
 * recording expected/actual hashes and mismatch metrics for every block.
 */
export function runCatalogVisualRegression(
  blocks: RegistryBlockMetadata[],
  golden: CatalogGoldenFixture,
  threshold: VisualThreshold = DEFAULT_VISUAL_THRESHOLD,
): CatalogRegressionReport {
  const effectiveThreshold = assertValidThreshold(threshold);
  const goldenById = new Map(golden.blocks.map((record) => [record.blockId, record]));

  const sortedBlocks = [...blocks].sort((a, b) => a.id.localeCompare(b.id));
  const entries: CatalogRegressionEntry[] = sortedBlocks.map((block) => {
    const record = goldenById.get(block.id);
    if (!record) {
      const width = 64;
      const height = 36;
      const frameIndex = block.preview?.sampleFrame ?? 0;
      const actual = renderCatalogBlockRepresentativeFrame(block, frameIndex, { width, height });
      const totalPixels = width * height;
      return {
        blockId: block.id,
        category: block.category,
        frameIndex,
        width,
        height,
        expected: { hash: "missing" },
        actual: { hash: hashRgbaBuffer(actual) },
        maxChannelDelta: 255,
        mismatchedPixels: totalPixels,
        totalPixels,
        mismatchRatio: 1,
        passed: false,
      };
    }

    const actual = renderCatalogBlockRepresentativeFrame(block, record.frameIndex, {
      width: record.width,
      height: record.height,
    });
    const actualHash = hashRgbaBuffer(actual);
    const totalPixels = record.width * record.height;
    const exactMatch = actualHash === record.hash;

    return {
      blockId: block.id,
      category: block.category,
      frameIndex: record.frameIndex,
      width: record.width,
      height: record.height,
      expected: { hash: record.hash },
      actual: { hash: actualHash },
      maxChannelDelta: exactMatch ? 0 : 255,
      mismatchedPixels: exactMatch ? 0 : totalPixels,
      totalPixels,
      mismatchRatio: exactMatch ? 0 : 1,
      passed: exactMatch,
    };
  });

  return {
    version: CATALOG_REGRESSION_VERSION,
    passed: entries.every((entry) => entry.passed),
    threshold: effectiveThreshold,
    entries,
  };
}
