/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  TRANSCRIPT_MODEL_VERSION,
  createTranscriptModel,
  fromSrt,
  fromVtt,
  getActiveWordAt,
  toSrt,
  toVtt,
} from './model';
import { checkTextOverflow, runCaptionAndFontPreflight } from './preflight';

describe('caption transcript model and SRT/VTT conversion (S8-02)', () => {
  it('round-trips TranscriptModel v1 through SRT and VTT accurately', () => {
    const model = createTranscriptModel(
      [
        { id: 'c2', startMs: 2500, endMs: 5000, text: 'Second cue\nline two' },
        { id: 'c1', startMs: 0, endMs: 2250, text: 'First cue' },
      ],
      'en',
    );

    expect(model.version).toBe(TRANSCRIPT_MODEL_VERSION);
    expect(model.language).toBe('en');
    expect(model.cues.map((c) => c.id)).toEqual(['c1', 'c2']);

    const srt = toSrt(model);
    expect(srt).toContain('00:00:00,000 --> 00:00:02,250');
    const fromSrtModel = fromSrt(srt);
    expect(fromSrtModel.cues).toHaveLength(2);
    expect(fromSrtModel.cues[0]).toMatchObject({ startMs: 0, endMs: 2250, text: 'First cue' });
    expect(fromSrtModel.cues[1]).toMatchObject({
      startMs: 2500,
      endMs: 5000,
      text: 'Second cue\nline two',
    });

    const vtt = toVtt(model);
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(vtt).toContain('00:00:02.500 --> 00:00:05.000');
    const fromVttModel = fromVtt(vtt);
    expect(fromVttModel.cues).toHaveLength(2);
    expect(fromVttModel.cues[1]).toMatchObject({
      startMs: 2500,
      endMs: 5000,
      text: 'Second cue\nline two',
    });
  });

  it('preserves word-level timing from VTT inline timestamps and resolves getActiveWordAt', () => {
    const vtt = [
      'WEBVTT',
      '',
      '00:01.000 --> 00:03.000',
      '<00:01.000>Hello <00:01.500>orbital <00:02.200>world',
    ].join('\n');

    const parsed = fromVtt(vtt);
    expect(parsed.cues).toHaveLength(1);
    const cue = parsed.cues[0]!;
    expect(cue.text).toBe('Hello orbital world');
    expect(cue.words).toEqual([
      { text: 'Hello', startMs: 1000, endMs: 1500 },
      { text: 'orbital', startMs: 1500, endMs: 2200 },
      { text: 'world', startMs: 2200, endMs: 3000 },
    ]);

    expect(getActiveWordAt(cue, 999)).toBeNull();
    expect(getActiveWordAt(cue, 1000)?.text).toBe('Hello');
    expect(getActiveWordAt(cue, 1500)?.text).toBe('orbital');
    expect(getActiveWordAt(cue, 2999)?.text).toBe('world');
    expect(getActiveWordAt(cue, 3000)).toBeNull();
  });
});

describe('caption font preflight and text overflow detection (S8-02)', () => {
  it('passes when required fonts are loaded and cues fit within safe line limits', () => {
    const transcript = createTranscriptModel([
      { id: 'c1', startMs: 0, endMs: 2000, text: 'Clear and concise caption.' },
    ]);

    const result = runCaptionAndFontPreflight({
      transcript,
      requiredFonts: [{ family: 'Inter', required: true }],
      loadedFontFamilies: ['Inter'],
      maxWidthPx: 1400,
      fontSizePx: 28,
      maxLines: 2,
      maxCharsPerLine: 42,
    });

    expect(result).toEqual({ ok: true, issues: [] });
  });

  it('reports FONT_NOT_LOADED, TEXT_OVERFLOW, and EMPTY_CUE diagnostics accurately', () => {
    const overflowCheck = checkTextOverflow({
      text: 'This caption sentence is deliberately much longer than forty-two characters per line across multiple lines.',
      fontFamily: 'Inter',
      fontSizePx: 32,
      maxWidthPx: 700,
      maxLines: 2,
      maxCharsPerLine: 36,
    });
    expect(overflowCheck.overflows).toBe(true);
    expect(overflowCheck.estimatedLines).toBeGreaterThan(2);

    const transcript = createTranscriptModel([
      {
        id: 'cue-long',
        startMs: 0,
        endMs: 3000,
        text: 'This caption sentence is deliberately much longer than forty-two characters per line so it overflows two lines.',
      },
      {
        id: 'cue-empty',
        startMs: 3000,
        endMs: 4000,
        text: '   ',
      },
    ]);

    const preflight = runCaptionAndFontPreflight({
      transcript,
      requiredFonts: [
        { family: 'Inter', required: true },
        { family: 'OptionalMono', required: false },
      ],
      loadedFontFamilies: [],
      maxWidthPx: 800,
      fontSizePx: 32,
      maxLines: 2,
      maxCharsPerLine: 40,
    });

    expect(preflight.ok).toBe(false);
    expect(preflight.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'FONT_NOT_LOADED',
          severity: 'error',
          fontFamily: 'Inter',
        }),
        expect.objectContaining({
          code: 'FONT_NOT_LOADED',
          severity: 'warning',
          fontFamily: 'OptionalMono',
        }),
        expect.objectContaining({
          code: 'TEXT_OVERFLOW',
          severity: 'error',
          cueId: 'cue-long',
        }),
        expect.objectContaining({
          code: 'EMPTY_CUE',
          severity: 'warning',
          cueId: 'cue-empty',
        }),
      ]),
    );
  });
});
