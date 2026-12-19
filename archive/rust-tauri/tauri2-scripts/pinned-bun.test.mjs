/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveBun } from "./pinned-bun.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const noTools = () => assert.fail("cache reuse must not download or extract Bun");

function fixture(t, arch = "arm64") {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "bun-pin-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cache = join(root, "cache");
  const bun = join(cache, "orbital-tauri2-bun", `v1.4.5-${arch}`, "bun");
  const asset = arch === "arm64" ? "bun-darwin-aarch64" : "bun-darwin-x64";
  const executable = `synthetic Bun 1.4.5 ${arch}\n`;
  mkdirSync(join(root, asset));
  writeFileSync(join(root, asset, "bun"), executable);
  const zip = join(root, "fixture.zip");
  execFileSync("/usr/bin/zip", ["-q", zip, `${asset}/bun`], { cwd: root, env: {} });
  const archive = readFileSync(zip);
  const artifacts = { [arch]: { asset, archive: digest(archive), executable: digest(executable) } };
  const config = { cache, platform: "darwin", arch, artifacts, offline: false };
  const calls = [];
  const run = (file, args, options) => {
    calls.push(file);
    if (file === "/usr/bin/curl") {
      assert.equal(args.at(-1), `https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/${asset}.zip`);
      assert.deepEqual(args.slice(args.indexOf("--proto-redir"), args.indexOf("--proto-redir") + 2), ["--proto-redir", "=https"]);
      writeFileSync(args.at(-2), archive);
    } else {
      assert.equal(file, "/usr/bin/unzip");
      execFileSync(file, args, options);
    }
  };
  return { root, bun, executable, config, calls, run };
}

for (const arch of ["arm64", "x64"]) {
  test(`installs verified ${arch} bytes and reuses the private cache offline`, (t) => {
    const { bun, executable, config, calls, run } = fixture(t, arch);
    assert.throws(() => resolveBun({ ...config, offline: true, run: noTools }), /Populate the cache online/);
    assert.equal(resolveBun({ ...config, run }), bun);
    assert.equal(readFileSync(bun, "utf8"), executable);
    assert.deepEqual(calls, ["/usr/bin/curl", "/usr/bin/unzip"]);
    assert.deepEqual(readdirSync(dirname(bun)), ["bun"]);
    assert.equal(resolveBun({ ...config, offline: true, run: noTools }), bun);
  });
}

test("rejects a verified cache under a writable root or ancestor", (t) => {
  const { root, config, run } = fixture(t);
  resolveBun({ ...config, run });
  for (const path of [config.cache, root]) {
    chmodSync(path, 0o777);
    try {
      assert.throws(() => resolveBun({ ...config, offline: true, run: noTools }), {
        message: `Unsafe Tauri 2 Bun cache directory: ${path}. Use a canonical, protected XDG_CACHE_HOME.`,
      });
    } finally {
      chmodSync(path, 0o700);
    }
  }
  const alias = join(root, "alias");
  symlinkSync(config.cache, alias);
  assert.throws(() => resolveBun({ ...config, cache: alias, offline: true, run: noTools }), /Unsafe Tauri 2 Bun cache directory/);
});

test("rejects cache roots on a different volume before creating directories", { skip: process.platform !== "darwin" }, (t) => {
  const { root, config } = fixture(t);
  assert.notEqual(statSync("/dev").dev, statSync("/private").dev);
  const missing = join("/dev", basename(root));
  for (const cache of ["/dev", join(missing, "nested")]) {
    assert.throws(() => resolveBun({ ...config, cache, offline: true, run: noTools }), /macOS startup data volume/);
  }
  assert.equal(existsSync(missing), false);
});

test("allows deny-only ACLs and rejects ACL grants on a cache ancestor", { skip: process.platform !== "darwin" }, (t) => {
  const { root, bun, config, run } = fixture(t);
  assert.equal(resolveBun({ ...config, run }), bun);
  execFileSync("/bin/chmod", ["+a", "everyone deny delete", root]);
  try {
    assert.equal(resolveBun({ ...config, offline: true, run: noTools }), bun);
    execFileSync("/bin/chmod", ["+a", "everyone allow delete_child", root]);
    assert.throws(() => resolveBun({ ...config, offline: true, run: noTools }), /Unsafe Tauri 2 Bun cache directory ACL/);
  } finally {
    execFileSync("/bin/chmod", ["-N", root]);
  }
});

test("rejects an interrupted or unverified archive before extraction", (t) => {
  const { bun, config, run } = fixture(t);
  const interrupted = (file, args) => {
    assert.equal(file, "/usr/bin/curl");
    writeFileSync(args.at(-2), "partial");
    throw new Error("download interrupted");
  };
  assert.throws(() => resolveBun({ ...config, run: interrupted }), /download interrupted/);
  assert.deepEqual(readdirSync(dirname(bun)), []);
  assert.throws(() => resolveBun({
    ...config, run: (file, args) => {
      assert.equal(file, "/usr/bin/curl");
      writeFileSync(args.at(-2), "modified archive");
    },
  }), /SHA-256 mismatch/);
  assert.deepEqual(readdirSync(dirname(bun)), []);
  assert.equal(resolveBun({ ...config, run }), bun);
});

test("rejects incorrect executable bytes before publishing", (t) => {
  const { bun, config, calls, run } = fixture(t);
  config.artifacts.arm64.executable = digest("expected other executable bytes");
  assert.throws(() => resolveBun({ ...config, run }), /SHA-256 mismatch/);
  assert.deepEqual(calls, ["/usr/bin/curl", "/usr/bin/unzip"]);
  assert.deepEqual(readdirSync(dirname(bun)), []);
});

test("reuses an entry published concurrently only if its hash matches", (t) => {
  const { bun, config, executable, run } = fixture(t);
  const install = (bytes) => resolveBun({
    ...config, run: (file, args, options) => {
      run(file, args, options);
      if (file === "/usr/bin/unzip") writeFileSync(bun, bytes, { mode: 0o500 });
    },
  });
  assert.throws(() => install("invalid concurrent entry"), /SHA-256 mismatch/);
  assert.equal(readFileSync(bun, "utf8"), "invalid concurrent entry");
  rmSync(bun);
  assert.equal(install(executable), bun);
  assert.deepEqual(readdirSync(dirname(bun)), ["bun"]);
});

test("rejects wrong architecture, version, and symlinked cache entries without fetching", (t) => {
  const { root, bun, executable, config } = fixture(t);
  assert.throws(() => resolveBun({ ...config, arch: "ia32", run: noTools }), /requires macOS arm64 or x64/);
  assert.throws(() => resolveBun({ ...config, platform: "linux", run: noTools }), /requires macOS arm64 or x64/);
  mkdirSync(dirname(dirname(bun)), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(bun), { mode: 0o700 });
  for (const bytes of [executable.replace("arm64", "x64"), executable.replace("1.4.5", "1.4.4"), ""]) {
    writeFileSync(bun, bytes, { mode: 0o500 });
    assert.throws(() => resolveBun({ ...config, run: noTools }), /Invalid cached Bun.*SHA-256 mismatch/);
    rmSync(bun);
  }
  const other = join(root, "other-bun");
  writeFileSync(other, executable, { mode: 0o500 });
  symlinkSync(other, bun);
  assert.throws(() => resolveBun({ ...config, run: noTools }), /Invalid cached Bun/);
});

test("offline CLI never invokes a Bun executable from PATH", { skip: process.platform !== "darwin" }, (t) => {
  const { root, config } = fixture(t);
  writeFileSync(join(root, "bun"), "#!/bin/sh\necho PATH-BUN-EXECUTED\n", { mode: 0o700 });
  const script = fileURLToPath(new URL("./pinned-bun.mjs", import.meta.url));
  const colonCache = `${config.cache}:invalid`;
  for (const [cache, error] of [
    ["", /Populate the cache online/],
    [config.cache, /Populate the cache online/],
    [colonCache, /separates PATH entries/],
  ]) {
    const result = spawnSync(process.execPath, [script, "--", "--version"], {
      env: { HOME: root, PATH: root, XDG_CACHE_HOME: cache, ORBITAL_TAURI2_BUN_OFFLINE: "1" },
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, error);
    if (cache !== colonCache) assert.ok(result.stderr.includes(cache || join(root, "Library", "Caches")));
  }
  assert.equal(existsSync(colonCache), false);
});
