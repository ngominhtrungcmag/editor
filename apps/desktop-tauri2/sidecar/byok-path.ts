/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { byokSocketPaths } from "@diffusionstudio/dapi/byok-socket";
import { cutover, smoke } from "./identity";

export const BYOK_PROFILE_DIRECTORY = smoke ? "orb-editor-test" : cutover ? "orb-editor-cut" : "orb-editor";

export function tauriByokRoot(create = false): string {
  const system = execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], {
    encoding: "utf8", env: {}, timeout: 1000, stdio: ["ignore", "pipe", "ignore"],
  }).trim().replace(/^\/var\//, "/private/var/");
  if (!system.startsWith("/")) throw new Error("Private socket directory is unavailable.");
  const root = join(system, BYOK_PROFILE_DIRECTORY);
  if (create) {
    try {
      mkdirSync(root, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  return root;
}

export function tauriByokSocketPath(): string {
  return byokSocketPaths(tauriByokRoot()).socket;
}
