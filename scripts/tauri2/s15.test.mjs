/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("offline Apple transcription helper", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "orbital-s15-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const helper = join(dir, "orbital-apple-ai");
  const source = fileURLToPath(new URL("../../packages/desktop-host/native/apple-ai/main.swift", import.meta.url));
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  const build = spawnSync("xcrun", ["--sdk", "macosx", "swiftc", "-module-cache-path", join(dir, "modules"),
    "-O", "-swift-version", "5", "-D", "TAURI_LOCAL_AI", "-target", `${arch}-apple-macos14.0`,
    source, "-o", helper], { encoding: "utf8", timeout: 90_000 });
  assert.ifError(build.error);
  assert.equal(build.status, 0, build.stderr);

  function run(...args) {
    const result = spawnSync(helper, args, { encoding: "utf8", timeout: 30_000 });
    assert.ifError(result.error);
    return result;
  }

  const probe = run("status");
  assert.equal(probe.status, 0, probe.stderr);
  const { macos, transcriptionLocales, transcribe, voiceLanguages, reasons } = JSON.parse(probe.stdout);
  const input = join(dir, "input.wav");
  const output = join(dir, "transcript.json");
  const transcribeFile = (locale) => run("transcribe", "--in", input, "--locale", locale, "--out", output);

  function fails(locale, message) {
    assert.equal(existsSync(output), false);
    const result = transcribeFile(locale);
    assert.equal(result.status, 1, result.stderr);
    assert.match(JSON.parse(result.stderr).error, message);
    assert.equal(existsSync(output), false);
  }

  await t.test("reports model availability and rejects unsupported locales", (t) => {
    assert.ok(Array.isArray(transcriptionLocales));
    assert.equal(transcribe, transcriptionLocales.length > 0);
    if (!transcribe) {
      assert.ok(reasons.transcribe);
      t.diagnostic(reasons.transcribe);
    }
    fails("zz-ZZ", Number.parseInt(macos, 10) >= 26 ? /does not support/ : /needs macOS 26/);
  });

  await t.test("rejects missing models without creating a transcript", (t) => {
    if (transcriptionLocales.includes("en-US") ||
        (!transcribe && !/model is installed/.test(reasons.transcribe))) {
      return t.skip("No suitable missing English model on this Mac");
    }
    fails("en-US", /transcription model is not installed/);
  });

  await t.test("transcribes a disposable spoken sample with timestamps", async (t) => {
    const locale = transcriptionLocales.find((locale) =>
      locale.startsWith("en-") && voiceLanguages.some((voice) => voice.startsWith("en-")));
    if (!locale) return t.skip("Requires an installed English voice and transcription model");
    const text = join(dir, "sample.txt");
    writeFileSync(text, "The quick brown fox jumps over the lazy dog.");
    const speech = run("speak", "--text-file", text, "--language", locale, "--out", input);
    assert.equal(speech.status, 0, speech.stderr);
    await t.test("rejects a valid audio file with read permission denied", { skip: process.getuid() === 0 }, () => {
      chmodSync(input, 0o000);
      try {
        assert.throws(() => accessSync(input, constants.R_OK), { code: "EACCES" });
        fails(locale, /.+/);
      } finally {
        chmodSync(input, 0o600);
      }
    });
    const result = transcribeFile(locale);
    assert.equal(result.status, 0, result.stderr);
    const { locale: actual, segments } = JSON.parse(readFileSync(output, "utf8"));
    assert.equal(actual, locale);
    assert.ok(segments.length > 0);
    for (const { start, end, text } of segments) {
      assert.ok(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start);
      assert.ok(text.trim());
    }
  });
});
