/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from "vitest";
import { parseTranscriptText } from "./transcript-text";

it("reads DAPI segments, millisecond cues and word-only captions", () => {
  expect(parseTranscriptText(JSON.stringify({ segments: [{ text: " Hi ", speaker: "A", words: [{ text: "Hi", start: 1.5 }] }] })))
    .toEqual([{ text: "Hi", start: 1.5, speaker: "A" }]);
  expect(parseTranscriptText(JSON.stringify({ cues: [{ text: "Cue", startMs: 2500 }] }))).toMatchObject([{ text: "Cue", start: 2.5 }]);
  expect(parseTranscriptText(JSON.stringify([{ words: [{ text: "two", start: 0 }, { text: "words", start: 1 }] }, null, {}])))
    .toMatchObject([{ text: "two words", start: 0 }]);
});

it("falls back to plain lines", () => {
  expect(parseTranscriptText("one\r\n\n two ")).toEqual([{ text: "one" }, { text: "two" }]);
  expect(parseTranscriptText("{}")).toEqual([]);
});
