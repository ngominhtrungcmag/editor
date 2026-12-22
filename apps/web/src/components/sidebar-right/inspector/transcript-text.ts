/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

type TranscriptLine = { text: string; start?: number; speaker?: string };

/** Reads the JSON transcript formats produced by the caption and DAPI tools. */
export function parseTranscriptText(value: string): TranscriptLine[] {
  try {
    const parsed: unknown = JSON.parse(value);
    const segments = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object'
        ? Array.isArray((parsed as { segments?: unknown }).segments)
          ? (parsed as { segments: unknown[] }).segments
          : Array.isArray((parsed as { cues?: unknown }).cues)
            ? (parsed as { cues: unknown[] }).cues
            : []
        : [];

    return segments.flatMap((segment): TranscriptLine[] => {
      if (!segment || typeof segment !== 'object') return [];
      const item = segment as { text?: unknown; speaker?: unknown; start?: unknown; startMs?: unknown; words?: unknown };
      const words = Array.isArray(item.words) ? item.words : [];
      const text = typeof item.text === 'string'
        ? item.text.trim()
        : words.map((word) => word && typeof word === 'object' && typeof (word as { text?: unknown }).text === 'string'
          ? (word as { text: string }).text
          : '').filter(Boolean).join(' ').trim();
      if (!text) return [];
      const wordStart = words[0] && typeof words[0] === 'object' ? (words[0] as { start?: unknown }).start : undefined;
      const start = typeof item.start === 'number'
        ? item.start
        : typeof item.startMs === 'number'
          ? item.startMs / 1000
          : typeof wordStart === 'number'
            ? wordStart
            : undefined;
      const speaker = typeof item.speaker === 'string' ? item.speaker : undefined;
      return [{ text, start, speaker }];
    });
  } catch {
    return value.split(/\r?\n/).map((text) => ({ text: text.trim() })).filter((line) => line.text.length > 0);
  }
}
