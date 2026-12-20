/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const TRANSCRIPT_MODEL_VERSION = 1 as const;

export type CaptionWord = {
  text: string;
  startMs: number;
  endMs: number;
  confidence?: number;
};

export type CaptionCue = {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  speaker?: string;
  words?: CaptionWord[];
};

export type TranscriptModel = {
  version: typeof TRANSCRIPT_MODEL_VERSION;
  language?: string;
  cues: CaptionCue[];
};

/** Creates a normalized `TranscriptModel` v1 with cues and optional word timings sorted chronologically. */
export function createTranscriptModel(cues: CaptionCue[], language?: string): TranscriptModel {
  const normalizedCues = cues
    .map((cue) => ({
      ...cue,
      ...(cue.words
        ? {
            words: [...cue.words]
              .map((w) => ({ ...w }))
              .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs),
          }
        : {}),
    }))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  return {
    version: TRANSCRIPT_MODEL_VERSION,
    ...(language !== undefined ? { language } : {}),
    cues: normalizedCues,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad3(n: number): string {
  return String(n).padStart(3, '0');
}

function formatTimestampMs(ms: number, decimalSep: ',' | '.'): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1000);
  const millis = clamped % 1000;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}${decimalSep}${pad3(millis)}`;
}

function parseTimestampMs(raw: string): number {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(?:(\d{1,3}):)?(\d{2}):(\d{2})[,.](\d{3})$/);
  if (!match) {
    throw new Error(`Invalid caption timestamp "${raw}".`);
  }
  const hours = match[1] !== undefined ? Number.parseInt(match[1], 10) : 0;
  const minutes = Number.parseInt(match[2]!, 10);
  const seconds = Number.parseInt(match[3]!, 10);
  const millis = Number.parseInt(match[4]!, 10);
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

/** Converts a `TranscriptModel` into SubRip (`.srt`) format. */
export function toSrt(transcript: TranscriptModel): string {
  return transcript.cues
    .map(
      (cue, index) =>
        `${index + 1}\n${formatTimestampMs(cue.startMs, ',')} --> ${formatTimestampMs(cue.endMs, ',')}\n${cue.text}`,
    )
    .join('\n\n');
}

/** Parses SubRip (`.srt`) content into a `TranscriptModel` v1. */
export function fromSrt(srt: string): TranscriptModel {
  const normalized = srt.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return createTranscriptModel([]);

  const blocks = normalized.split(/\n{2,}/);
  const cues: CaptionCue[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i]!.split('\n');
    const timingLineIdx = lines.findIndex((line) => line.includes('-->'));
    if (timingLineIdx === -1) continue;

    const timingLine = lines[timingLineIdx]!;
    const [rawStart, rawEndPart] = timingLine.split('-->');
    if (!rawStart || !rawEndPart) continue;

    const startMs = parseTimestampMs(rawStart);
    const endMs = parseTimestampMs(rawEndPart.trim().split(/\s+/)[0]!);
    const idCandidate = timingLineIdx > 0 ? lines[timingLineIdx - 1]!.trim() : '';
    const text = lines.slice(timingLineIdx + 1).join('\n').trim();

    cues.push({
      id: idCandidate && !/^\d+$/.test(idCandidate) ? idCandidate : `cue-${cues.length + 1}`,
      startMs,
      endMs,
      text,
    });
  }

  return createTranscriptModel(cues);
}

/** Converts a `TranscriptModel` into WebVTT (`.vtt`) format. */
export function toVtt(transcript: TranscriptModel): string {
  if (transcript.cues.length === 0) return 'WEBVTT\n';

  const body = transcript.cues
    .map(
      (cue) =>
        `${formatTimestampMs(cue.startMs, '.')} --> ${formatTimestampMs(cue.endMs, '.')}\n${cue.text}`,
    )
    .join('\n\n');

  return `WEBVTT\n\n${body}`;
}

function extractInlineVttWords(
  rawText: string,
  cueEndMs: number,
): { text: string; words?: CaptionWord[] } {
  const tagRe = /<((?:\d{1,3}:)?\d{2}:\d{2}[.,]\d{3})>/g;
  const matches = [...rawText.matchAll(tagRe)];
  if (matches.length === 0) {
    return { text: rawText };
  }

  const words: CaptionWord[] = [];
  for (let i = 0; i < matches.length; i++) {
    const current = matches[i]!;
    const startMs = parseTimestampMs(current[1]!);
    const sliceStart = (current.index ?? 0) + current[0].length;
    const sliceEnd = i + 1 < matches.length ? (matches[i + 1]!.index ?? rawText.length) : rawText.length;
    const nextStartMs = i + 1 < matches.length ? parseTimestampMs(matches[i + 1]![1]!) : cueEndMs;
    const chunk = rawText.slice(sliceStart, sliceEnd).replace(/<\/?[^>]+>/g, '').trim();
    if (chunk.length > 0) {
      words.push({
        text: chunk,
        startMs,
        endMs: Math.max(startMs, nextStartMs),
      });
    }
  }

  const plainText = rawText.replace(/<[^>]+>/g, '').replace(/[ \t]+/g, ' ').trim();
  return {
    text: plainText,
    ...(words.length > 0 ? { words } : {}),
  };
}

/** Parses WebVTT (`.vtt`) content into a `TranscriptModel` v1, preserving inline word timings when present. */
export function fromVtt(vtt: string): TranscriptModel {
  const normalized = vtt.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return createTranscriptModel([]);

  const blocks = normalized.split(/\n{2,}/);
  const cues: CaptionCue[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!.trim();
    if (!block) continue;
    if (i === 0 && block.startsWith('WEBVTT')) continue;
    if (block.startsWith('NOTE') || block.startsWith('STYLE') || block.startsWith('REGION')) {
      continue;
    }

    const lines = block.split('\n');
    const timingLineIdx = lines.findIndex((line) => line.includes('-->'));
    if (timingLineIdx === -1) continue;

    const timingLine = lines[timingLineIdx]!;
    const [rawStart, rawEndPart] = timingLine.split('-->');
    if (!rawStart || !rawEndPart) continue;

    const startMs = parseTimestampMs(rawStart);
    const endMs = parseTimestampMs(rawEndPart.trim().split(/\s+/)[0]!);
    const idCandidate = timingLineIdx > 0 ? lines[timingLineIdx - 1]!.trim() : '';
    const rawText = lines.slice(timingLineIdx + 1).join('\n').trim();
    const { text, words } = extractInlineVttWords(rawText, endMs);

    cues.push({
      id: idCandidate || `cue-${cues.length + 1}`,
      startMs,
      endMs,
      text,
      ...(words ? { words } : {}),
    });
  }

  return createTranscriptModel(cues);
}

/** Returns the active `CaptionWord` at `timeMs` (`startMs <= timeMs < endMs`), or `null` if none matches. */
export function getActiveWordAt(cue: CaptionCue, timeMs: number): CaptionWord | null {
  if (!cue.words || cue.words.length === 0) return null;
  for (const word of cue.words) {
    if (timeMs >= word.startMs && timeMs < word.endMs) {
      return word;
    }
  }
  return null;
}
