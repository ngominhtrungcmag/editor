/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const signature = Buffer.from("89504e470d0a1a0a", "hex");
const unsupported = "This Mac does not offer 4x upscaling.";
const oldOS = "Upscaling needs macOS 26 or later.";
const limit = "Upscaled image exceeds the local processing limit.";

function pngChunk(type, data) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function image(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  return Buffer.concat([
    signature,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("native Apple upscale dimensions and limits", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "orbital-s16b-"));
  try {
    const helper = join(dir, "orbital-apple-ai");
    const source = fileURLToPath(new URL("../../packages/desktop-host/native/apple-ai/main.swift", import.meta.url));
    const arch = process.arch === "arm64" ? "arm64" : "x86_64";
    execFileSync("xcrun", ["--sdk", "macosx", "swiftc", "-module-cache-path", join(dir, "modules"),
      "-O", "-swift-version", "5", "-D", "TAURI_LOCAL_AI", "-target", `${arch}-apple-macos14.0`, source, "-o", helper],
    { timeout: 120_000 });

    function run(name, bytes, scale = "4") {
      const input = join(dir, `${name}.png`);
      const output = join(dir, `${name}-output.png`);
      writeFileSync(input, bytes);
      const result = spawnSync(helper, ["upscale", "--in", input, "--out", output, "--scale", scale],
        { encoding: "utf8", timeout: 190_000 });
      if (result.error) throw result.error;
      assert.deepEqual(readFileSync(input), bytes);
      assert.equal(result.signal, null);
      if (result.status === 0) {
        assert.deepEqual(JSON.parse(result.stdout), { ok: true });
        return { png: readFileSync(output) };
      }
      assert.equal(result.status, 1);
      assert.equal(existsSync(output), false);
      return JSON.parse(result.stderr);
    }

    const valid = run("valid", image(512, 384));
    const macOSMajor = Number(execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).split(".")[0]);
    await t.test("requires macOS 26 or later", { skip: macOSMajor >= 26 }, () => {
      assert.equal(valid.error, oldOS);
    });
    await t.test("rejects an invalid scale", { skip: macOSMajor < 26 }, () => {
      assert.equal(run("scale", image(512, 384), "NaN").error, "invalid --scale");
    });
    await t.test("rejects output over either axis cap or the pixel budget", (t) => {
      if (valid.error === unsupported || valid.error === oldOS) {
        return t.skip(valid.error);
      }
      assert.equal(run("width", image(2049, 32)).error, limit);
      assert.equal(run("height", image(32, 2049)).error, limit);
      assert.equal(run("area", image(1025, 1024)).error, limit);
    });
    await t.test("produces a separate 4x PNG with the original aspect ratio", (t) => {
      if (valid.error === unsupported || valid.error === oldOS
        || valid.error === "The Apple upscaling model is not installed for this image size.") {
        return t.skip(valid.error);
      }
      assert.ok(valid.png, valid.error);
      assert.deepEqual(valid.png.subarray(0, 8), signature);
      assert.deepEqual([valid.png.readUInt32BE(16), valid.png.readUInt32BE(20)], [2048, 1536]);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
