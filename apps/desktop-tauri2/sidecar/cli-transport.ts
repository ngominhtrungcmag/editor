/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { constants, closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

declare const ORBITAL_TAURI2_SMOKE: boolean;
const profile = typeof ORBITAL_TAURI2_SMOKE === "boolean" && ORBITAL_TAURI2_SMOKE
  ? "studio.diffusion.orbital.tauri2.smoke"
  : "studio.diffusion.orbital.tauri2";

export function tauriTransport(path = join(homedir(), "Library/Application Support", profile, "mcp/endpoint.json")) {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw Object.assign(new Error("Orbital Studio is not running."), { code: "ECONNREFUSED" });
    }
    throw new Error("Orbital Studio MCP discovery is unavailable.");
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 ||
        stat.size > 1024 || stat.nlink !== 1) throw new Error();
    const contents = Buffer.alloc(1025);
    const size = readSync(fd, contents, 0, contents.length, 0);
    if (size !== stat.size || size > 1024) throw new Error();
    const { url, authorization } = JSON.parse(contents.toString("utf8", 0, size));
    if (typeof url !== "string" || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/mcp$/.test(url) ||
        typeof authorization !== "string" || !/^Bearer [a-f0-9]{32}$/.test(authorization)) throw new Error();
    return new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: authorization }, redirect: "error" },
    });
  } catch {
    throw new Error("Invalid Orbital Studio MCP discovery file.");
  } finally {
    closeSync(fd);
  }
}
