/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cliExecutable, compileFlags, launch, sidecarExecutable } from "./launch.mjs";

const local = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const { devDependencies, scripts } = JSON.parse(readFileSync(local("package.json"), "utf8"));
const lock = JSON.parse(readFileSync(local("package-lock.json"), "utf8"));

test("builds packaged web assets before running the local CLI", () => {
  for (const [mode, args] of [
    ["dev", ["dev", "--no-dev-server"]],
    ["build", ["build", "--no-bundle"]],
    ["make", ["build"]],
  ]) {
    const calls = [];
    launch(mode, (...args) => calls.push(args), (args, options) => calls.push(["npm", args, options]), () => {});
    const cwd = local("");
    const web = ["exec", "--workspace=@diffusionstudio/web", "--"];
    assert.deepEqual(calls, [
      ["npm", [...web, "tsc", "-b"], { cwd }],
      ["npm", [...web, "vite", "build", "--mode", "tauri", "--base=./", "--outDir=../desktop-tauri/web", "--emptyOutDir"], { cwd }],
      ["bun", ["build", ...compileFlags, local("apps/desktop-tauri/sidecar/main.ts"), "--outfile", sidecarExecutable], {
        cwd: local("apps/desktop-tauri/target/m8-check/"), stdio: "inherit",
      }],
      [process.execPath, [local("scripts/tauri/bundle-cli.mjs")], {
        cwd: local("apps/desktop-tauri/target/m8-check/"), stdio: "inherit",
      }],
      ["bun", ["build", ...compileFlags, "orbital-cli.mjs", "--outfile", cliExecutable], {
        cwd: local("apps/desktop-tauri/target/m8-check/"), stdio: "inherit",
      }],
      [process.execPath, [local("node_modules/@tauri-apps/cli/tauri.js"), ...args, "--config",
        JSON.stringify({ bundle: { externalBin: ["target/m8-check/orbital-agent-host", "target/m8-check/orbital-cli"] } })], {
        cwd: local("apps/desktop-tauri/"), stdio: "inherit",
      }],
    ]);
  }
});

test("stops before CLI launch on asset build failure or unknown modes", () => {
  const fail = () => assert.fail("Tauri CLI started");
  assert.throws(() => launch("dev", fail, () => { throw new Error("asset build failed"); }), /asset build failed/);
  assert.throws(() => launch("constructor", fail, fail), /Expected a Tauri command/);
});

test("keeps Tauri 3, Electron and browser commands available", () => {
  assert.equal(scripts.dev, "npm run dev:desktop");
  assert.equal(scripts["dev:desktop:tauri3"], "node scripts/tauri/launch.mjs dev");
  assert.equal(scripts["build:desktop:tauri3"], "node scripts/tauri/launch.mjs build");
  assert.equal(scripts["make:tauri3"], "node scripts/tauri/launch.mjs make");
  assert.equal(scripts["dev:desktop:electron"], "node scripts/dev-desktop.mjs");
  assert.equal(scripts["build:desktop:electron"], "npm run build --workspace=@diffusionstudio/desktop");
  assert.equal(scripts["make:electron"], "npm run make --workspace=@diffusionstudio/desktop");
  assert.equal(scripts["dev:web_v1"], "npm run dev --workspace=@diffusionstudio/web");
  assert.equal(devDependencies["@tauri-apps/cli"], "3.0.0-alpha.7");
  assert.equal(lock.packages["node_modules/@tauri-apps/cli"].version, "3.0.0-alpha.7");
});
