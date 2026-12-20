/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { FontRequirement } from '../contract';
import type { TranscriptModel } from './model';

export type TextOverflowCheckInput = {
  text: string;
  fontFamily: string;
  fontSizePx: number;
  maxWidthPx: number;
  maxLines: number;
  maxCharsPerLine?: number;
  averageCharWidthRatio?: number;
};

export type CaptionPreflightIssue = {
  code: 'FONT_NOT_LOADED' | 'TEXT_OVERFLOW' | 'EMPTY_CUE';
  severity: 'error' | 'warning';
  cueId?: string;
  fontFamily?: string;
  message: string;
  remediation: string;
};

/** Estimates wrapped line count and checks whether `text` overflows `maxLines` within `maxWidthPx` / `maxCharsPerLine`. */
export function checkTextOverflow(input: TextOverflowCheckInput): {
  overflows: boolean;
  estimatedLines: number;
  longestLineChars: number;
} {
  const ratio = input.averageCharWidthRatio ?? 0.56;
  const charWidthPx = Math.max(1, input.fontSizePx * ratio);
  const widthCapacityChars = Math.max(1, Math.floor(input.maxWidthPx / charWidthPx));
  const effectiveCharsPerLine =
    input.maxCharsPerLine !== undefined
      ? Math.max(1, Math.min(input.maxCharsPerLine, widthCapacityChars))
      : widthCapacityChars;

  const paragraphs = input.text.replace(/\r\n?/g, '\n').split('\n');
  let estimatedLines = 0;
  let longestLineChars = 0;

  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      estimatedLines += 1;
      continue;
    }

    const words = trimmed.split(/\s+/);
    let currentLen = 0;
    let linesInParagraph = 1;

    for (const word of words) {
      if (word.length > effectiveCharsPerLine) {
        if (currentLen > 0) {
          longestLineChars = Math.max(longestLineChars, currentLen);
          linesInParagraph += 1;
          currentLen = 0;
        }
        const chunks = Math.ceil(word.length / effectiveCharsPerLine);
        linesInParagraph += chunks - 1;
        currentLen = word.length % effectiveCharsPerLine || effectiveCharsPerLine;
        longestLineChars = Math.max(longestLineChars, word.length);
        continue;
      }

      const candidateLen = currentLen === 0 ? word.length : currentLen + 1 + word.length;
      if (candidateLen <= effectiveCharsPerLine) {
        currentLen = candidateLen;
      } else {
        longestLineChars = Math.max(longestLineChars, currentLen);
        linesInParagraph += 1;
        currentLen = word.length;
      }
    }

    longestLineChars = Math.max(longestLineChars, currentLen);
    estimatedLines += linesInParagraph;
  }

  return {
    overflows: estimatedLines > input.maxLines,
    estimatedLines,
    longestLineChars,
  };
}

/** Validates that required caption fonts are loaded and no caption cue is empty or overflows its safe box. */
export function runCaptionAndFontPreflight(options: {
  transcript: TranscriptModel;
  requiredFonts: FontRequirement[];
  loadedFontFamilies: Iterable<string>;
  maxWidthPx: number;
  fontSizePx: number;
  maxLines?: number;
  maxCharsPerLine?: number;
}): { ok: boolean; issues: CaptionPreflightIssue[] } {
  const issues: CaptionPreflightIssue[] = [];
  const loaded = new Set(
    Array.from(options.loadedFontFamilies, (family) => family.trim().toLowerCase()),
  );

  for (const font of options.requiredFonts) {
    if (!loaded.has(font.family.trim().toLowerCase())) {
      issues.push({
        code: 'FONT_NOT_LOADED',
        severity: font.required === false ? 'warning' : 'error',
        fontFamily: font.family,
        message: `Font "${font.family}" is not loaded before caption render.`,
        remediation: `Load or bundle font "${font.family}" and await readiness before rendering.`,
      });
    }
  }

  const primaryFont = options.requiredFonts[0]?.family ?? 'sans-serif';
  const maxLines = options.maxLines ?? 2;

  for (const cue of options.transcript.cues) {
    if (cue.text.trim().length === 0) {
      issues.push({
        code: 'EMPTY_CUE',
        severity: 'warning',
        cueId: cue.id,
        message: `Caption cue "${cue.id}" has empty text.`,
        remediation: 'Remove the empty cue or populate caption text.',
      });
      continue;
    }

    const overflow = checkTextOverflow({
      text: cue.text,
      fontFamily: primaryFont,
      fontSizePx: options.fontSizePx,
      maxWidthPx: options.maxWidthPx,
      maxLines,
      maxCharsPerLine: options.maxCharsPerLine,
    });

    if (overflow.overflows) {
      issues.push({
        code: 'TEXT_OVERFLOW',
        severity: 'error',
        cueId: cue.id,
        message: `Caption cue "${cue.id}" wraps to ${overflow.estimatedLines} lines (max ${maxLines}).`,
        remediation: 'Shorten cue text, split into shorter cues, or reduce fontSizePx.',
      });
    }
  }

  return {
    ok: issues.every((issue) => issue.severity !== 'error'),
    issues,
  };
}
