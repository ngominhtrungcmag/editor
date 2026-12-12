/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import type { Stats } from "node:fs";

type ByokSocketPaths = { directory: string; socket: string };

const DIRECTORY = "diffusionstudio";
const SOCKET = "byok.sock";

export function supportsByokSocket(): boolean {
  return process.platform === "darwin" || process.platform === "linux";
}

function runtimeRoot(): string {
  if (!supportsByokSocket()) throw new Error("BYOK via the CLI and MCP requires macOS or Linux");
  if (process.platform === "linux") {
    const root = process.env.XDG_RUNTIME_DIR;
    if (!root || !isAbsolute(root) || resolve(root) !== root) {
      throw new Error("BYOK requires an absolute, canonical XDG_RUNTIME_DIR");
    }
    return root;
  }
  return execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], {
    encoding: "utf8",
    env: {},
    timeout: 1_000,
  }).trim();
}

export function byokSocketPaths(testRoot?: string): ByokSocketPaths {
  const root = testRoot ?? runtimeRoot();
  const directory = join(privateTempRoot(root), DIRECTORY);
  return { directory, socket: join(directory, SOCKET) };
}

function privateTempRoot(root: string): string {
  if (!isAbsolute(root) || root.includes("\0")) throw new Error("Invalid BYOK temporary root");
  // macOS reports /var, an OS alias for /private/var.
  const absoluteRoot = resolve(process.platform === "darwin" && root.startsWith("/var/")
    ? "/private" + root
    : root);
  checkSocketLength(join(absoluteRoot, DIRECTORY, SOCKET));
  checkPrivatePath(absoluteRoot, "directory");
  if (realpathSync(absoluteRoot) !== absoluteRoot) throw new Error("BYOK temporary root is not canonical");
  for (let parent = dirname(absoluteRoot); ; parent = dirname(parent)) {
    const info = lstatSync(parent);
    if (!info.isDirectory() || (info.uid !== 0 && info.uid !== process.getuid?.()) ||
        ((info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0)) {
      throw new Error("BYOK temporary root has an unsafe ancestor");
    }
    if (dirname(parent) === parent) return absoluteRoot;
  }
}

function checkSocketLength(socket: string): void {
  // macOS sockaddr_un.sun_path has 104 bytes, including its terminator.
  if (Buffer.byteLength(socket) > 103) throw new Error("BYOK socket path is too long");
}

export function validateByokSocketDirectory(directory: string): void {
  privateTempRoot(dirname(directory));
  checkPrivatePath(directory, "directory");
  if (realpathSync(directory) !== directory) throw new Error("BYOK socket directory is not canonical");
}

/** Validate the directory and socket immediately before connecting. */
export function validateByokSocket(socket: string): Stats {
  if (socket.includes("\0") || resolve(socket) !== socket) throw new Error("Invalid BYOK socket path");
  checkSocketLength(socket);
  validateByokSocketDirectory(dirname(socket));
  return checkPrivatePath(socket, "socket");
}

function checkPrivatePath(path: string, type: "directory" | "socket"): Stats {
  const info = lstatSync(path);
  const correctType = type === "directory" ? info.isDirectory() : info.isSocket();
  const mode = type === "directory" ? 0o700 : 0o600;
  if (!correctType || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== mode) {
    throw new Error(`BYOK ${type} is not a private ${type}`);
  }
  return info;
}
