/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { npm } from "../lib/npm.mjs";
import { resolveBun } from "./pinned-bun.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const host = fileURLToPath(new URL("../../apps/desktop-tauri2/", import.meta.url));
const sidecarStage = fileURLToPath(new URL("../../apps/desktop-tauri2/target/sidecars/", import.meta.url));
const targetTriple = process.platform === "darwin"
  ? `${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`
  : process.platform === "win32"
    ? `${process.arch === "arm64" ? "aarch64" : "x86_64"}-pc-windows-msvc`
    : `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-gnu`;
export const sidecarExecutable = `orbital-agent-host-${targetTriple}`;
export const compileFlags = ["--compile", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig"];
const sidecarEntry = fileURLToPath(new URL("../../apps/desktop-tauri2/sidecar/main.ts", import.meta.url));
export const cliExecutable = sidecarExecutable.replace("orbital-agent-host", "orbital-cli");
const appleExecutable = sidecarExecutable.replace("orbital-agent-host", "orbital-apple-ai");
const appleSource = fileURLToPath(new URL("../../packages/desktop-host/native/apple-ai/main.swift", import.meta.url));
const bundleCli = fileURLToPath(new URL("./bundle-cli.mjs", import.meta.url));
const viteConfig = fileURLToPath(new URL("./vite.config.ts", import.meta.url));
const smokeViteConfig = fileURLToPath(new URL("./vite.smoke.config.ts", import.meta.url));
const target = join(host, "target");
export const identifier = "studio.orbital.editor";
export const smokeIdentifier = `${identifier}.smoke`;
export const cutoverProduct = "Diffusion Studio";
export const cutoverIdentifier = "studio.diffusion.editor";
const verifyBundle = fileURLToPath(new URL("./verify-bundle.mjs", import.meta.url));
const signLocal = fileURLToPath(new URL("./sign-local.mjs", import.meta.url));
const minimumMacOS = "14.0";
const commands = {
  dev: ["dev", "--no-dev-server"],
  build: ["build", "--no-bundle"],
  make: ["build", "--features", "custom-protocol"],
  smoke: ["build", "--features", "packaged-smoke"],
};

export function launch(mode, run = execFileSync, runNpm = npm, mkdir = mkdirSync, cutover = false, resolveCompiler = resolveBun) {
  if (!Object.hasOwn(commands, mode)) {
    throw new Error("Expected a Tauri command: dev, build, make, or smoke");
  }
  if (cutover && mode !== "make") throw new Error("--cutover requires make");
  const smoke = mode === "smoke";
  const fixture = smoke ? "smoke" : cutover ? "cutover" : null;
  const buildTarget = fixture ? join(target, fixture) : target;
  const stage = fixture ? join(buildTarget, "sidecars") : sidecarStage;
  const stagePath = fixture ? `target/${fixture}/sidecars` : "target/sidecars";
  const config = { bundle: { externalBin: [`${stagePath}/orbital-agent-host`, `${stagePath}/orbital-cli`] } };
  if (smoke) {
    const { app } = JSON.parse(readFileSync(join(host, "tauri.conf.json"), "utf8"));
    Object.assign(config, {
      productName: "Orbital Studio Tauri 2 Smoke",
      identifier: smokeIdentifier,
      build: { frontendDist: "target/smoke/web" },
      app: { windows: app.windows.map((window) => ({ ...window, title: "Orbital Studio Tauri 2 Smoke", incognito: true })) },
    });
    config.bundle.macOS = { infoPlist: null };
  }
  if (cutover) {
    const { app } = JSON.parse(readFileSync(join(host, "tauri.conf.json"), "utf8"));
    Object.assign(config, {
      productName: cutoverProduct,
      identifier: cutoverIdentifier,
      build: { frontendDist: "target/cutover/web" },
      app: { windows: app.windows.map((window) => ({ ...window, title: cutoverProduct })) },
    });
    config.bundle.macOS = { infoPlist: "src/cutover.plist" };
  }
  const env = { ...process.env, CARGO_TARGET_DIR: buildTarget, MACOSX_DEPLOYMENT_TARGET: minimumMacOS };
  const cli = run("cargo", ["tauri", "--version"], { cwd: host, encoding: "utf8" });
  if (!/^tauri-cli 2\./.test(cli)) throw new Error("Tauri 2 requires the Cargo tauri-cli version 2.");
  const bun = resolveCompiler();
  const web = ["exec", "--workspace=@orbital/web", "--"];
  runNpm([...web, "tsc", "-b"], { cwd: root });
  const webOutput = fixture ? `target/${fixture}/web` : "web";
  runNpm([...web, "vite", "build", "--config", smoke ? smokeViteConfig : viteConfig, "--mode", "tauri", "--base=./", `--outDir=../desktop-tauri2/${webOutput}`, "--emptyOutDir"], {
    cwd: root,
    env: { ...process.env, ORBITAL_TAURI2_CUTOVER: cutover ? "1" : "0", VITE_TAURI_ELECTRON_CUTOVER: String(cutover) },
  });
  mkdir(stage, { recursive: true });
  if (process.platform === "darwin") {
    run("xcrun", ["--sdk", "macosx", "swiftc", "-module-cache-path", "swift-module-cache", "-O", "-swift-version", "5", "-D", "TAURI_LOCAL_AI",
        "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos${minimumMacOS}`,
        appleSource, "-o", appleExecutable], { cwd: stage, stdio: "inherit" });
    run("/usr/bin/codesign", ["--force", "--sign", "-", appleExecutable], { cwd: stage, stdio: "inherit" });
  }
  if (process.platform === "darwin") config.bundle.externalBin.push(`${stagePath}/orbital-apple-ai`);
  run(bun, ["build", ...compileFlags, ...(smoke ? ["--define", "ORBITAL_TAURI2_SMOKE=true"] : cutover ? ["--define", "ORBITAL_TAURI2_CUTOVER=true"] : []), sidecarEntry, "--outfile", sidecarExecutable], { cwd: stage, stdio: "inherit" });
  run(process.execPath, [bundleCli, ...(smoke ? ["--smoke"] : cutover ? ["--cutover"] : [])], { cwd: stage, stdio: "inherit" });
  run(bun, ["build", ...compileFlags, "orbital-cli.mjs", "--outfile", cliExecutable], { cwd: stage, stdio: "inherit" });
  const command = cutover ? ["build", "--features", "custom-protocol,electron-cutover"] : commands[mode];
  const packageLocally = mode === "make" || smoke;
  run("cargo", ["tauri", ...command, ...(packageLocally ? ["--no-sign"] : []), "--config", JSON.stringify(config)], { cwd: host, env, stdio: "inherit" });
  if (packageLocally) {
    const product = smoke ? "Orbital Studio Tauri 2 Smoke" : cutover ? cutoverProduct : "Orbital Studio Tauri 2";
    const bundle = join(buildTarget, "release/bundle/macos", `${product}.app`);
    const flags = smoke ? ["--smoke"] : cutover ? ["--cutover"] : [];
    if (process.platform === "darwin") {
      run(process.execPath, [signLocal, bundle, ...flags], { cwd: host, stdio: "inherit" });
      run(process.execPath, [verifyBundle, bundle, ...flags], { cwd: host, stdio: "inherit" });
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [mode, flag, ...extra] = process.argv.slice(2);
    if (extra.length || (flag && flag !== "--cutover")) throw new Error("Unexpected Tauri build option");
    launch(mode, undefined, undefined, undefined, flag === "--cutover");
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.status || 1;
  }
}
