/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

try {
  const [path] = process.argv.slice(2);
  if (process.platform !== "darwin" || process.argv.length !== 3 || !path?.endsWith(".app")) {
    throw new Error("Usage on macOS: node scripts/tauri/sign-local.mjs <disposable Orbital Studio.app>");
  }

  const app = resolve(path);
  const frameworks = join(app, "Contents", "Frameworks");
  const framework = join(frameworks, "Chromium Embedded Framework.framework");
  const libraries = join(framework, "Libraries");
  const dylibs = readdirSync(libraries).filter((name) => name.endsWith(".dylib"));
  const helpers = readdirSync(frameworks).filter((name) => /^orbital-desktop Helper(?: \(.+\))?\.app$/.test(name));
  if (!statSync(join(app, "Contents", "MacOS", "orbital-desktop")).isFile()
    || !dylibs.length || !helpers.includes("orbital-desktop Helper (Renderer).app")) {
    throw new Error("Expected a packaged Orbital Studio CEF app");
  }

  for (const item of [
    ...dylibs.map((name) => join(libraries, name)),
    framework,
    join(app, "Contents", "MacOS", "orbital-agent-host"),
    join(app, "Contents", "MacOS", "orbital-cli"),
    ...helpers.map((name) => join(frameworks, name)),
    app,
  ]) {
    execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", item], { stdio: "inherit" });
  }
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--verbose=2", app], { stdio: "inherit" });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
