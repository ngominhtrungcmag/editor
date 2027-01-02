/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// After build:tinyasr, supply a local model and a 16 kHz mono PCM WAV with speech past 5 s.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import electron from "electron";

const [model, wav, language, lastPhrase, helper = fileURLToPath(new URL("../dist/tinyasr/helper.js", import.meta.url))] = process.argv.slice(2);
assert(lastPhrase, "Usage: node scripts/tinyasr-smoke.mjs <model> <wav> <language> <final phrase> [helper]");
const dir = mkdtempSync(join(tmpdir(), "tinyasr-smoke-"));
try {
  const output = join(dir, "result.json");
  execFileSync(electron, [helper, model, wav, output], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, timeout: 60_000,
  });
  const result = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(result.language, language);
  const text = result.segments.map((segment) => segment.text).join(" ");
  assert(text.toLowerCase().includes(lastPhrase.toLowerCase()), text);
  let end = 0;
  for (const { startMs, endMs } of result.segments.flatMap((segment) => segment.words)) {
    assert(Number.isFinite(endMs) && startMs >= end && endMs >= startMs, "Invalid word timing");
    end = endMs;
  }
  assert(end > 5000, "Use a clip with speech beyond the first 5-second chunk");
  console.log(`${language} (${end} ms): ${text}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
