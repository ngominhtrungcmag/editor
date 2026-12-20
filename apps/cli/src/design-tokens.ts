/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const DESIGN_TOKENS_VERSION = 1 as const;

export type FrameDesignTokens = {
  version: typeof DESIGN_TOKENS_VERSION;
  safeArea: {
    horizontalPercent: number;
    verticalPercent: number;
    actionSafePercent: number;
  };
  typography: {
    fontFamily: string;
    displayPx: number;
    headlinePx: number;
    titlePx: number;
    bodyPx: number;
    captionPx: number;
  };
  motion: {
    frameDrivenOnly: boolean;
    enterFrames: number;
    exitFrames: number;
    minHoldFrames: number;
    defaultEasing: string;
  };
  captions: {
    maxLines: number;
    maxCharsPerLine: number;
    bottomSafePercent: number;
  };
  colors: {
    background: string;
    surface: string;
    primaryText: string;
    secondaryText: string;
    accent: string;
    danger: string;
    success: string;
  };
  logoAndTransitions: {
    maxLogoHeightPercent: number;
    minClearSpacePx: number;
    defaultTransitionFrames: number;
  };
};

export const DEFAULT_FRAME_TOKENS: FrameDesignTokens = {
  version: DESIGN_TOKENS_VERSION,
  safeArea: {
    horizontalPercent: 10,
    verticalPercent: 10,
    actionSafePercent: 5,
  },
  typography: {
    fontFamily: "Inter, system-ui, sans-serif",
    displayPx: 72,
    headlinePx: 56,
    titlePx: 40,
    bodyPx: 28,
    captionPx: 24,
  },
  motion: {
    frameDrivenOnly: true,
    enterFrames: 12,
    exitFrames: 10,
    minHoldFrames: 30,
    defaultEasing: "cubic-bezier(0.22, 1, 0.36, 1)",
  },
  captions: {
    maxLines: 2,
    maxCharsPerLine: 42,
    bottomSafePercent: 10,
  },
  colors: {
    background: "#0F172A",
    surface: "#1E293B",
    primaryText: "#F8FAFC",
    secondaryText: "#CBD5E1",
    accent: "#6E56CF",
    danger: "#EF4444",
    success: "#22C55E",
  },
  logoAndTransitions: {
    maxLogoHeightPercent: 8,
    minClearSpacePx: 24,
    defaultTransitionFrames: 10,
  },
};

export type DesignTokenValidationIssue = {
  path: string;
  code: string;
  message: string;
};

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function parseHexRgb(hex: string): [number, number, number] {
  if (!HEX_COLOR_RE.test(hex)) {
    throw new Error(`Invalid hex color "${hex}": expected #RGB or #RRGGBB.`);
  }
  const raw = hex.slice(1);
  const expanded =
    raw.length === 3
      ? `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`
      : raw;
  return [
    Number.parseInt(expanded.slice(0, 2), 16),
    Number.parseInt(expanded.slice(2, 4), 16),
    Number.parseInt(expanded.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r8, g8, b8] = parseHexRgb(hex);
  const linearize = (channel: number): number => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(r8) + 0.7152 * linearize(g8) + 0.0722 * linearize(b8);
}

/** Computes WCAG 2.1 contrast ratio (`1` to `21`) between two hex colors. */
export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Validates `FrameDesignTokens` against safe-area, typography, motion, caption, hex, and WCAG AA contrast rules. */
export function validateDesignTokens(tokens: FrameDesignTokens): {
  ok: boolean;
  issues: DesignTokenValidationIssue[];
} {
  const issues: DesignTokenValidationIssue[] = [];

  if (tokens.version !== DESIGN_TOKENS_VERSION) {
    issues.push({
      path: "version",
      code: "INVALID_TOKENS_VERSION",
      message: `Design tokens version must be ${DESIGN_TOKENS_VERSION}.`,
    });
  }

  const { horizontalPercent, verticalPercent, actionSafePercent } = tokens.safeArea;
  if (
    !Number.isFinite(horizontalPercent)
    || horizontalPercent < 5
    || horizontalPercent > 25
    || !Number.isFinite(verticalPercent)
    || verticalPercent < 5
    || verticalPercent > 25
    || !Number.isFinite(actionSafePercent)
    || actionSafePercent < 2
    || actionSafePercent > 15
    || actionSafePercent > horizontalPercent
  ) {
    issues.push({
      path: "safeArea",
      code: "INVALID_SAFE_AREA",
      message:
        "Safe-area percentages must keep title-safe in [5, 25], action-safe in [2, 15], and action-safe <= horizontalPercent.",
    });
  }

  const { fontFamily, displayPx, headlinePx, titlePx, bodyPx, captionPx } = tokens.typography;
  if (typeof fontFamily !== "string" || fontFamily.trim().length === 0) {
    issues.push({
      path: "typography.fontFamily",
      code: "INVALID_TYPOGRAPHY_SCALE",
      message: "typography.fontFamily must be a non-empty string.",
    });
  }
  const sizes = [displayPx, headlinePx, titlePx, bodyPx, captionPx];
  if (
    !sizes.every((n) => Number.isFinite(n) && n > 0)
    || !(displayPx > headlinePx && headlinePx > titlePx && titlePx > bodyPx && bodyPx >= captionPx && captionPx >= 16)
  ) {
    issues.push({
      path: "typography",
      code: "INVALID_TYPOGRAPHY_SCALE",
      message: "Typography scale must satisfy displayPx > headlinePx > titlePx > bodyPx >= captionPx >= 16.",
    });
  }

  const { frameDrivenOnly, enterFrames, exitFrames, minHoldFrames, defaultEasing } = tokens.motion;
  if (
    frameDrivenOnly !== true
    || !Number.isSafeInteger(enterFrames)
    || enterFrames <= 0
    || !Number.isSafeInteger(exitFrames)
    || exitFrames <= 0
    || !Number.isSafeInteger(minHoldFrames)
    || minHoldFrames <= 0
    || typeof defaultEasing !== "string"
    || defaultEasing.trim().length === 0
  ) {
    issues.push({
      path: "motion",
      code: "INVALID_MOTION_RULES",
      message: "Motion rules require frameDrivenOnly === true, positive integer frame counts, and non-empty defaultEasing.",
    });
  }

  const { maxLines, maxCharsPerLine, bottomSafePercent } = tokens.captions;
  if (
    !Number.isSafeInteger(maxLines)
    || maxLines < 1
    || maxLines > 3
    || !Number.isSafeInteger(maxCharsPerLine)
    || maxCharsPerLine < 20
    || maxCharsPerLine > 60
    || !Number.isFinite(bottomSafePercent)
    || bottomSafePercent < verticalPercent
  ) {
    issues.push({
      path: "captions",
      code: "INVALID_CAPTION_HIERARCHY",
      message: "Captions must keep maxLines in [1, 3], maxCharsPerLine in [20, 60], and bottomSafePercent >= safeArea.verticalPercent.",
    });
  }

  const colorEntries = Object.entries(tokens.colors) as Array<[keyof FrameDesignTokens["colors"], string]>;
  for (const [key, value] of colorEntries) {
    if (!HEX_COLOR_RE.test(value)) {
      issues.push({
        path: `colors.${key}`,
        code: "INVALID_HEX_COLOR",
        message: `Color "${key}" (${String(value)}) must be a valid #RGB or #RRGGBB hex value.`,
      });
    }
  }

  if (HEX_COLOR_RE.test(tokens.colors.background) && HEX_COLOR_RE.test(tokens.colors.primaryText)) {
    const primaryContrast = contrastRatio(tokens.colors.primaryText, tokens.colors.background);
    if (primaryContrast < 4.5) {
      issues.push({
        path: "colors.primaryText",
        code: "INSUFFICIENT_CONTRAST",
        message: `Primary text contrast ratio ${primaryContrast.toFixed(2)} is below WCAG AA minimum 4.5:1.`,
      });
    }
  }

  if (HEX_COLOR_RE.test(tokens.colors.background) && HEX_COLOR_RE.test(tokens.colors.secondaryText)) {
    const secondaryContrast = contrastRatio(tokens.colors.secondaryText, tokens.colors.background);
    if (secondaryContrast < 4.5) {
      issues.push({
        path: "colors.secondaryText",
        code: "INSUFFICIENT_CONTRAST",
        message: `Secondary text contrast ratio ${secondaryContrast.toFixed(2)} is below WCAG AA minimum 4.5:1.`,
      });
    }
  }

  return {
    ok: issues.length === 0,
    issues,
  };
}
