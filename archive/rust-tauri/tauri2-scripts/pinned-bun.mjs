/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync,
  mkdtempSync, openSync, readSync, rmSync, statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const release = "1.4.5";
const releaseUrl = `https://github.com/oven-sh/bun/releases/download/bun-v${release}/`;
const maxBytes = 128 * 1024 * 1024;
// The release ZIP and executable pins identify builds verified to target macOS 14.
const pins = {
  arm64: {
    asset: "bun-darwin-aarch64",
    archive: "b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10",
    executable: "e2984124f1514e1e6bbda20adedbf07a02c443c6a5828853a15c7c7abf78e19f",
  },
  x64: {
    asset: "bun-darwin-x64",
    archive: "a4972e778cce4b6a194d7d289f326aa61576d71d80b7a53e9da2f3739566e5fd",
    executable: "88f97645b270aef20f9f9442f1658461cab3e7128e658af4615144e3396f084a",
  },
};

function checkHash(path, expected, executable = false) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maxBytes ||
      (executable && (info.uid !== process.getuid() || (info.mode & 0o077) || !(info.mode & 0o100)))) {
      throw new Error("expected a private regular Bun file with valid size and permissions");
    }
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(1024 * 1024);
    let size = 0;
    for (let length; (length = readSync(fd, buffer)) > 0;) {
      size += length;
      if (size > maxBytes) throw new Error("Bun file exceeds the size limit");
      hash.update(buffer.subarray(0, length));
    }
    if (hash.digest("hex") !== expected) throw new Error("Bun SHA-256 mismatch");
  } finally {
    closeSync(fd);
  }
}

function prepareCache(cache, base, dir) {
  const ancestry = [dir];
  while (ancestry[0] !== "/") ancestry.unshift(dirname(ancestry[0]));
  const uid = process.getuid();
  const darwin = process.platform === "darwin";
  const dataDevice = darwin ? statSync("/private").dev : undefined;
  const rootDevice = darwin ? statSync("/").dev : undefined;
  for (const path of ancestry) {
    const privateEntry = path === base || path === dir;
    let info = lstatSync(path, { throwIfNoEntry: false });
    // macOS can have a separate system volume above the startup data volume.
    if (darwin && (info?.dev ?? statSync(dirname(path)).dev) !== dataDevice &&
      (!info || path === cache || privateEntry || info.dev !== rootDevice)) {
      throw new Error(`Tauri 2 Bun cache must be on the macOS startup data volume: ${path}. Use a protected XDG_CACHE_HOME on that volume.`);
    }
    if (!info) {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      info = lstatSync(path);
    }
    // A root-owned sticky ancestor protects its root- or user-owned child from replacement.
    const stickyAncestor = !privateEntry && path !== cache && info.uid === 0 && (info.mode & 0o1000);
    if (!info.isDirectory() || (info.uid !== 0 && info.uid !== uid) ||
      (privateEntry && (info.uid !== uid || (info.mode & 0o077))) ||
      ((info.mode & 0o022) && !stickyAncestor)) {
      throw new Error(`Unsafe Tauri 2 Bun cache directory: ${path}. Use a canonical, protected XDG_CACHE_HOME.`);
    }
    if (darwin) {
      const [, ...acl] = execFileSync("/bin/ls", ["-bnlde", path], {
        encoding: "utf8", env: { LC_ALL: "C" },
      }).trimEnd().split("\n");
      // macOS home and Library directories commonly have a deny-delete ACL.
      if (acl.some((entry) => !/^\s+\d+: \S+ (?:inherited )?deny /.test(entry))) {
        throw new Error(`Unsafe Tauri 2 Bun cache directory ACL: ${path}. Use a protected XDG_CACHE_HOME.`);
      }
    }
  }
}

export function resolveBun({
  cache = process.env.XDG_CACHE_HOME || join(homedir(), "Library", "Caches"),
  platform = process.platform,
  arch = process.arch,
  offline = process.env.ORBITAL_TAURI2_BUN_OFFLINE === "1",
  run = execFileSync,
  artifacts = pins,
} = {}) {
  if (platform !== "darwin" || !Object.hasOwn(pins, arch)) {
    throw new Error(`Tauri 2 pinned Bun requires macOS arm64 or x64 (got ${platform}/${arch})`);
  }
  if (!isAbsolute(cache)) throw new Error("Tauri 2 Bun cache root must be absolute");
  if (cache.includes(":")) throw new Error("Tauri 2 Bun cache root must not contain ':' because it separates PATH entries");
  cache = resolve(cache);
  const pin = artifacts[arch];
  const base = join(cache, "orbital-tauri2-bun");
  const dir = join(base, `v${release}-${arch}`);
  const bun = join(dir, "bun");
  prepareCache(cache, base, dir);

  try {
    checkHash(bun, pin.executable, true);
    return bun;
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw new Error(`Invalid cached Bun at ${bun} (${error.message}). Remove the invalid entry and retry online.`);
    }
  }
  if (offline) throw new Error(`Verified Bun ${release} is missing at ${bun}. Populate the cache online first.`);

  const temp = mkdtempSync(join(dir, ".install-"));
  try {
    const zip = join(temp, "bun.zip");
    const executable = join(temp, "bun");
    run("/usr/bin/curl", [
      "--disable", "--fail", "--silent", "--show-error", "--location",
      "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "5",
      "--connect-timeout", "15", "--max-time", "120", "--max-filesize", String(maxBytes),
      "--output", zip, `${releaseUrl}${pin.asset}.zip`,
    ], { env: {}, timeout: 125_000 });
    checkHash(zip, pin.archive);
    const output = openSync(executable, "wx", 0o600);
    try {
      run("/usr/bin/unzip", ["-p", zip, `${pin.asset}/bun`], {
        env: {}, stdio: ["ignore", output, "pipe"], timeout: 30_000,
      });
    } finally {
      closeSync(output);
    }
    checkHash(executable, pin.executable);
    chmodSync(executable, 0o500);
    // Publish atomically without replacing a cache entry from another installer.
    try {
      linkSync(executable, bun);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    checkHash(bun, pin.executable, true);
    return bun;
  } catch (error) {
    throw new Error(`Could not cache verified Bun ${release} (${arch}) at ${bun}: ${error.code || error.message.split("\n")[0]}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [separator, ...args] = process.argv.slice(2);
    if (separator !== undefined && (separator !== "--" || !args.length)) {
      throw new Error("Usage: node pinned-bun.mjs [-- <bun arguments>]");
    }
    const bun = resolveBun();
    if (separator) execFileSync(bun, args, { stdio: "inherit" });
    else console.log(bun);
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.status || 1;
  }
}
