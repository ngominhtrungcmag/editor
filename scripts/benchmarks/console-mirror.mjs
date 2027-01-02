/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Synthetic V8 experiment; node --expose-gc scripts/benchmarks/console-mirror.mjs
import assert from "node:assert/strict";
import { createConsoleMirror } from "../../apps/desktop/src/console-mirror.ts";

if (!global.gc) throw new Error("Run this script with node --expose-gc");
const limit = 4000;
const size = 1 << 20;
const count = 64;

// Reference: the slice-and-annotate implementation at adb92b7.
function reference() {
  const entries = [];
  return {
    entries,
    pushLog(level, message, source) {
      const over = message.length - limit;
      const bounded = over > 0 ? `${message.slice(0, limit)}… (${over} more chars)` : message;
      entries.push({ ts: Date.now(), level, message: bounded, source });
    },
  };
}

function sample() {
  global.gc();
  global.gc();
  return process.memoryUsage();
}

function populate(mirror, makeMessage) {
  for (let i = 0; i < count; i++) mirror.pushLog("info", makeMessage(i), "project.js:1");
}

const fixtures = {
  "JS strings": (i) => JSON.stringify({ scene: "x".repeat(size - 20), i }),
  "external strings": (i) => Buffer.alloc(size, 32 + i).toString("latin1"),
};

console.log(`Node ${process.version}, V8 ${process.versions.v8}; 64 synthetic ~1 MiB messages per run, no Electron process.`);
for (const [fixture, makeMessage] of Object.entries(fixtures)) {
  for (const [implementation, createMirror] of [["reference", reference], ["current", () => createConsoleMirror(limit)]]) {
    const mirror = createMirror();
    const before = sample();
    populate(mirror, makeMessage);
    const after = sample();
    assert.equal(mirror.entries.length, count);
    const last = makeMessage(count - 1);
    assert.equal(mirror.entries.at(-1).message, `${last.slice(0, limit)}… (${last.length - limit} more chars)`);
    console.log(JSON.stringify({
      fixture, implementation, entries: count,
      visibleMessageChars: mirror.entries.reduce((sum, entry) => sum + entry.message.length, 0),
      heapDeltaBytes: after.heapUsed - before.heapUsed, externalDeltaBytes: after.external - before.external,
    }));
    mirror.entries.length = 0;
  }
}
