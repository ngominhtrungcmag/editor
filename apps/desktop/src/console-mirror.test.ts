/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { createConsoleMirror, LOG_SOURCE_MAX } from "./console-mirror";

describe("desktop console mirror", () => {
  it("keeps empty, short and exactly-at-limit fields unchanged", () => {
    const mirror = createConsoleMirror(4);
    mirror.pushLog("info", "", "");
    mirror.pushLog("warning", "🪐", "foo.ts:3");
    mirror.pushLog("debug", "abcd", "s".repeat(LOG_SOURCE_MAX));
    expect(mirror.entries.map(({ ts, ...fields }) => ({ timed: Number.isFinite(ts), ...fields }))).toEqual([
      { timed: true, level: "info", message: "", source: "" },
      { timed: true, level: "warning", message: "🪐", source: "foo.ts:3" },
      { timed: true, level: "debug", message: "abcd", source: "s".repeat(LOG_SOURCE_MAX) },
    ]);
  });

  it("copies only the displayed UTF-16 prefix of each oversized field", () => {
    const mirror = createConsoleMirror(4);
    const source = "a".repeat(LOG_SOURCE_MAX);
    // The retained prefix contains both an unpaired low and a split high surrogate.
    mirror.pushLog("error", "A\udfffB🪐suffix", source + "/long");
    expect(mirror.entries[0]!.message).toBe("A\udfffB\ud83e… (7 more chars)");
    expect(mirror.entries[0]!.source).toBe(source + "… (5 more chars)");
  });

  it("shares recent entries across renderer documents, evicting the oldest first", () => {
    const mirror = createConsoleMirror(24);
    const renderer = (source: string) => (text: string) => mirror.pushLog("info", text, source);
    const beforeReload = renderer("old.js:1");
    for (let i = 0; i < 2000; i++) beforeReload(String(i));
    renderer("new.js:2")("new");
    expect(mirror.entries).toHaveLength(2000);
    expect(mirror.entries[0]).toMatchObject({ message: "1", source: "old.js:1" });
    expect(mirror.entries.at(-1)).toMatchObject({ message: "new", source: "new.js:2" });
  });
});
