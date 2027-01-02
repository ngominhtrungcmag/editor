/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { parseWords, readWav, toTranscriptJson } from "./tinyasr-format";

function wav(samples: number[], { rate = 16_000, extra = Buffer.alloc(0) } = {}): Buffer {
  const header = Buffer.alloc(36);
  header.write("RIFF", 0, "latin1");
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt16LE(16, 34);
  const data = Buffer.alloc(8 + samples.length * 2);
  data.write("data", 0, "latin1");
  data.writeUInt32LE(samples.length * 2, 4);
  samples.forEach((sample, index) => data.writeInt16LE(sample, 8 + index * 2));
  return Buffer.concat([header, extra, data]);
}

describe("tinyasr format", () => {
  it("validates word payloads and preserves joined text", () => {
    for (const json of ['{}', '[null]', '[{"text":"a","start":0,"end":1e999}]', '[{"text":"a","start":2,"end":1}]']) {
      expect(() => parseWords(json)).toThrow("invalid words");
    }
    const words = parseWords('[{"text":"We","start":0,"end":0.2},{"text":"’re","join":true,"start":0.2,"end":0.3}]');
    expect(toTranscriptJson(words, "en", 1).segments[0]!.text).toBe("We’re");
    expect(() => toTranscriptJson(words.reverse(), "en", 1)).toThrow("unordered");
  });

  it("reads samples after other chunks and rejects other audio", () => {
    expect([...readWav(wav([1, -2, 32_767]))]).toEqual([1, -2, 32_767]);
    expect([...readWav(wav([5], { extra: Buffer.from("LIST\x03\0\0\0abc\0", "latin1") }))]).toEqual([5]);
    expect(() => readWav(wav([1], { rate: 44_100 }))).toThrow("16 kHz mono");
    expect(() => readWav(Buffer.from("not a wav file"))).toThrow("not a WAV");
  });

  it("splits on sentence ends and long pauses", () => {
    const { segments } = toTranscriptJson([
      { text: "Hello.", start: 0, end: 0.6 }, { text: "Bye", start: 0.8, end: 1.4 }, { text: "now", start: 3, end: 3.6 },
    ], "en", 4);
    expect(segments.map(({ text }) => text)).toEqual(["Hello.", "Bye", "now"]);
  });

  it("holds one-frame words until the next word, never past it or the audio", () => {
    const { segments } = toTranscriptJson([
      { text: "Xin", start: 0, end: 0.04 }, { text: "chào", start: 0.24, end: 0.28 }, { text: "bạn", start: 1, end: 1.04 },
    ], "vi", 1.2);
    expect(segments[0]!.words.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[0, 240], [240, 740], [1000, 1200]]);
  });

  it("uses raw pauses for sentence breaks and caps overlaps and the last frame", () => {
    const { segments } = toTranscriptJson([
      { text: "One", start: 0, end: 0.04 }, { text: "Two", start: 1.2, end: 1.24 },
    ], "en", 1.21);
    expect(segments.map(({ endMs }) => endMs)).toEqual([500, 1210]);
    const overlap = toTranscriptJson([
      { text: "One", start: 0, end: 0.6 }, { text: "two", start: 0.4, end: 0.7 },
    ], "en", 1);
    expect(overlap.segments[0]!.words[0]!.endMs).toBe(400);
  });
});
