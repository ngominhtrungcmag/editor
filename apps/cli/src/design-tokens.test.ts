/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_FRAME_TOKENS,
  contrastRatio,
  validateDesignTokens,
  type FrameDesignTokens,
} from "./design-tokens";
import { collectProjectContext } from "./production-loop";

const REPO_FRAME_MD = fileURLToPath(new URL("../../../docs/brand/FRAME.md", import.meta.url));
const FIXTURE_DIR = fileURLToPath(new URL("../../../tests/fixtures/orbital-basic", import.meta.url));

const REQUIRED_FRAME_SECTIONS = [
  "## Camera-Safe Area",
  "## Typography Scale",
  "## Motion Rules",
  "## Caption Hierarchy",
  "## Contrast & Accessibility",
  "## Brand Colors",
  "## Logo & Transition Rules",
] as const;

describe("FRAME.md and design tokens (S7-02)", () => {
  it("documents all 7 required sections in docs/brand/FRAME.md", () => {
    expect(existsSync(REPO_FRAME_MD)).toBe(true);
    const content = readFileSync(REPO_FRAME_MD, "utf8");
    for (const heading of REQUIRED_FRAME_SECTIONS) {
      expect(content).toContain(heading);
    }
  });

  it("reads tests/fixtures/orbital-basic/FRAME.md directly in collectProjectContext", async () => {
    const ctx = await collectProjectContext(FIXTURE_DIR);
    expect(ctx.frameMd).not.toBeNull();
    expect(ctx.frameMd).toContain("docs/brand/FRAME.md");
    expect(ctx.frameMd).toContain("#0F172A");
  });

  it("validates DEFAULT_FRAME_TOKENS and computes WCAG 2.1 contrastRatio accurately", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(
      contrastRatio(DEFAULT_FRAME_TOKENS.colors.primaryText, DEFAULT_FRAME_TOKENS.colors.background),
    ).toBeGreaterThanOrEqual(4.5);

    expect(validateDesignTokens(DEFAULT_FRAME_TOKENS)).toEqual({ ok: true, issues: [] });
  });

  it("rejects invalid contrast, hex colors, safe-area bounds, typography scale, and non-frame-driven motion", () => {
    const clone = (): FrameDesignTokens => structuredClone(DEFAULT_FRAME_TOKENS);

    const lowContrast = clone();
    lowContrast.colors.primaryText = "#1E293B";
    expect(validateDesignTokens(lowContrast)).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ code: "INSUFFICIENT_CONTRAST" })]),
    });

    const badHex = clone();
    badHex.colors.accent = "purple";
    expect(validateDesignTokens(badHex)).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ code: "INVALID_HEX_COLOR" })]),
    });

    const badSafeArea = clone();
    badSafeArea.safeArea.horizontalPercent = 0;
    badSafeArea.safeArea.verticalPercent = 40;
    expect(validateDesignTokens(badSafeArea)).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ code: "INVALID_SAFE_AREA" })]),
    });

    const badType = clone();
    badType.typography.bodyPx = 90;
    expect(validateDesignTokens(badType)).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ code: "INVALID_TYPOGRAPHY_SCALE" })]),
    });

    const badMotion = clone();
    badMotion.motion.frameDrivenOnly = false;
    expect(validateDesignTokens(badMotion)).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ code: "INVALID_MOTION_RULES" })]),
    });
  });
});
