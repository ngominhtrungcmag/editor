/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export type TinyAsrWord = { text: string; start: number; end: number; join?: boolean };

export function parseWords(json: string): TinyAsrWord[] {
  const words: unknown = JSON.parse(json);
  if (!Array.isArray(words) || !words.every((word) => word && typeof word.text === "string"
    && Number.isFinite(word.start) && Number.isFinite(word.end) && word.start >= 0 && word.end >= word.start
    && (word.join === undefined || typeof word.join === "boolean"))) {
    throw new Error("TinyASR returned invalid words or timestamps.");
  }
  return words;
}

/** Reads the samples of the 16 kHz mono 16-bit WAV the editor sends to local engines. */
export function readWav(file: Buffer): Int16Array {
  if (file.toString("latin1", 0, 4) !== "RIFF" || file.toString("latin1", 8, 12) !== "WAVE") throw new Error("The audio is not a WAV file.");
  let isSupported = false;
  for (let offset = 12; offset + 8 <= file.length;) {
    const id = file.toString("latin1", offset, offset + 4);
    const size = file.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === "fmt ") {
      isSupported = file.readUInt16LE(start + 2) === 1 && file.readUInt32LE(start + 4) === 16_000 && file.readUInt16LE(start + 14) === 16;
    }
    if (id === "data") {
      if (!isSupported) throw new Error("The audio must be 16 kHz mono 16-bit WAV.");
      const bytes = Math.min(size, file.length - start) & ~1;
      // Copy: the data chunk can start at an odd address, which Int16Array rejects.
      return new Int16Array(new Uint8Array(file.subarray(start, start + bytes)).buffer);
    }
    offset = start + size + (size & 1);
  }
  throw new Error("The WAV file has no audio data.");
}

/** Single-token words, such as Vietnamese syllables, end one 40 ms frame after they start; hold them until the next word. */
const MIN_WORD_SECONDS = 0.5;

/** Groups words into sentences, in the JSON shape `normalizeWhisperCppTranscript` reads. */
export function toTranscriptJson(words: TinyAsrWord[], language: string, duration: number) {
  const sentences: TinyAsrWord[][] = [];
  for (const [index, word] of words.entries()) {
    const previous = words[index - 1];
    if (previous && previous.start > word.start) throw new Error("TinyASR returned unordered timestamps.");
    if (word.start >= duration) break;
    const limit = Math.min(words[index + 1]?.start ?? duration, duration);
    const end = Math.min(limit, Math.max(word.end, word.start + MIN_WORD_SECONDS));
    const isNew = !previous || /[.?!…。？！]["'”’)]*$/.test(previous.text.trim()) || word.start - previous.end > 1;
    if (isNew) sentences.push([]);
    sentences.at(-1)!.push({ ...word, end });
  }
  const ms = (seconds: number) => Math.round(seconds * 1000);
  return {
    language,
    segments: sentences.map((sentence) => ({
      startMs: ms(sentence[0]!.start),
      endMs: ms(sentence.at(-1)!.end),
      text: sentence.map(({ text, join }, index) => (index && !join ? " " : "") + text.trim()).join(""),
      words: sentence.map(({ text, start, end }) => ({ text, startMs: ms(start), endMs: ms(end) })),
    })),
  };
}
