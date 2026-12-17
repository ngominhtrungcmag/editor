/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { npm } from "../lib/npm.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const host = fileURLToPath(new URL("../../apps/desktop-tauri/", import.meta.url));
const sidecarStage = fileURLToPath(new URL("../../apps/desktop-tauri/target/m8-check/", import.meta.url));
export const sidecarExecutable = `orbital-agent-host-${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`;
export const compileFlags = ["--compile", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig"];
const sidecarEntry = fileURLToPath(new URL("../../apps/desktop-tauri/sidecar/main.ts", import.meta.url));
export const cliExecutable = sidecarExecutable.replace("orbital-agent-host", "orbital-cli");
const bundleCli = fileURLToPath(new URL("./bundle-cli.mjs", import.meta.url));
const sidecarConfig = JSON.stringify({ bundle: { externalBin: ["target/m8-check/orbital-agent-host", "target/m8-check/orbital-cli"] } });
const cli = fileURLToPath(new URL("../../node_modules/@tauri-apps/cli/tauri.js", import.meta.url));
const commands = {
  dev: ["dev", "--no-dev-server"],
  build: ["build", "--no-bundle"],
  make: ["build"],
};

export function launch(mode, run = execFileSync, runNpm = npm, mkdir = mkdirSync) {
  if (!Object.hasOwn(commands, mode)) {
    throw new Error("Expected a Tauri command: dev, build, or make");
  }
  const web = ["exec", "--workspace=@diffusionstudio/web", "--"];
  runNpm([...web, "tsc", "-b"], { cwd: root });
  runNpm([...web, "vite", "build", "--mode", "tauri", "--base=./", "--outDir=../desktop-tauri/web", "--emptyOutDir"], { cwd: root });
  mkdir(sidecarStage, { recursive: true });
  run("bun", ["build", ...compileFlags, sidecarEntry, "--outfile", sidecarExecutable], { cwd: sidecarStage, stdio: "inherit" });
  run(process.execPath, [bundleCli], { cwd: sidecarStage, stdio: "inherit" });
  run("bun", ["build", ...compileFlags, "orbital-cli.mjs", "--outfile", cliExecutable], { cwd: sidecarStage, stdio: "inherit" });
  run(process.execPath, [cli, ...commands[mode], "--config", sidecarConfig], { cwd: host, stdio: "inherit" });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    launch(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.status || 1;
  }
}
