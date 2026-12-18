/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { cutoverIdentifier, identifier as defaultIdentifier, smokeIdentifier } from "./launch.mjs";

try {
  const [path, mode, ...extra] = process.argv.slice(2);
  if (process.platform !== "darwin" || extra.length || (mode && !["--smoke", "--cutover"].includes(mode)) || !path?.endsWith(".app")) {
    throw new Error("Usage on macOS: node scripts/tauri2/sign-local.mjs <disposable .app> [--smoke|--cutover]");
  }

  const app = resolve(path);
  const contents = join(app, "Contents");
  const identifier = execFileSync("/usr/bin/plutil", [
    "-extract", "CFBundleIdentifier", "raw", join(contents, "Info.plist"),
  ], { encoding: "utf8" }).trim();
  const expected = mode === "--smoke" ? smokeIdentifier : mode === "--cutover" ? cutoverIdentifier : defaultIdentifier;
  if (identifier !== expected) {
    throw new Error("Expected the Orbital Studio Tauri 2 bundle");
  }
  const children = ["orbital-agent-host", "orbital-cli", "orbital-apple-ai"]
    .map((name) => join(contents, "MacOS", name));
  for (const child of children) {
    if (!existsSync(child) || !statSync(child).isFile()) {
      throw new Error(`Tauri 2 sidecar is missing: ${child}`);
    }
  }
  for (const item of [...children, app]) {
    execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", item], { stdio: "inherit" });
  }
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--verbose=2", app], { stdio: "inherit" });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
