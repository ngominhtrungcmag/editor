/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { cliExecutable, compileFlags, launch, sidecarExecutable } from "./launch.mjs";

const local = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const { scripts } = JSON.parse(readFileSync(local("package.json"), "utf8"));
const pinnedBun = "/fixture/verified/bun";
const resolveCompiler = () => pinnedBun;

test("loads the Tauri CLI transport directly in Node", async () => {
  const { tauriTransport } = await import("../../apps/desktop-tauri2/sidecar/cli-transport.ts");
  assert.equal(typeof tauriTransport, "function");
});

test("release, smoke and cutover select distinct private roots under a synthetic temporary directory", { skip: process.platform !== "darwin" }, async (t) => {
  const root = mkdtempSync("/private/tmp/orb-editor-profile-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ["orbital2", "orbital2-test", "orb-editor", "orb-editor-test", "orb-editor-cut"]) {
    mkdirSync(join(root, name), { mode: 0o700 });
  }
  for (const [mode, name] of [["release", "orb-editor"], ["smoke", "orb-editor-test"], ["cutover", "orb-editor-cut"]]) {
    const { outputFiles: [bundle] } = await build({
      stdin: {
        contents: `export { tauriByokSocketPath } from ${JSON.stringify(local("apps/desktop-tauri2/sidecar/byok-path.ts"))};`,
        resolveDir: local(""),
      },
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      define: {
        ORBITAL_TAURI2_SMOKE: JSON.stringify(mode === "smoke"),
        ORBITAL_TAURI2_CUTOVER: JSON.stringify(mode === "cutover"),
      },
    });
    const result = spawnSync(process.execPath, ["--input-type=module"], {
      encoding: "utf8",
      input: `
        import cp from "node:child_process";
        import { syncBuiltinESMExports } from "node:module";
        cp.execFileSync = (file, args) => {
          if (file !== "/usr/bin/getconf" || args[0] !== "DARWIN_USER_TEMP_DIR") throw new Error("Unexpected child process");
          return ${JSON.stringify(root)};
        };
        syncBuiltinESMExports();
        const source = ${JSON.stringify("data:text/javascript;base64," + Buffer.from(bundle.text).toString("base64"))};
        console.log((await import(source)).tauriByokSocketPath());
      `,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), join(root, name, "diffusionstudio", "byok.sock"));
  }
});

test("builds packaged web assets before running the local CLI", () => {
  for (const [mode, args] of [
    ["dev", ["dev", "--no-dev-server"]],
    ["build", ["build", "--no-bundle"]],
    ["make", ["build", "--features", "custom-protocol", "--no-sign"]],
  ]) {
    const calls = [];
    launch(mode, (...args) => { calls.push(args); return "tauri-cli 2.13.0"; },
      (args, options) => calls.push(["npm", args, options]), () => {}, false, resolveCompiler);
    const cwd = local("");
    const web = ["exec", "--workspace=@diffusionstudio/web", "--"];
    const stage = { cwd: local("apps/desktop-tauri2/target/sidecars/"), stdio: "inherit" };
    const apple = sidecarExecutable.replace("orbital-agent-host", "orbital-apple-ai");
    assert.deepEqual(calls, [
      ["cargo", ["tauri", "--version"], { cwd: local("apps/desktop-tauri2/"), encoding: "utf8" }],
      ["npm", [...web, "tsc", "-b"], { cwd }],
      ["npm", [...web, "vite", "build", "--config", local("scripts/tauri2/vite.config.ts"), "--mode", "tauri", "--base=./", "--outDir=../desktop-tauri2/web", "--emptyOutDir"], {
        cwd, env: { ...process.env, ORBITAL_TAURI2_CUTOVER: "0", VITE_TAURI_ELECTRON_CUTOVER: "false" },
      }],
      ["xcrun", ["--sdk", "macosx", "swiftc", "-module-cache-path", "swift-module-cache", "-O", "-swift-version", "5", "-D", "TAURI_LOCAL_AI",
        "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos14.0`,
        local("apps/desktop/native/apple-ai/main.swift"), "-o", apple], stage],
      ["/usr/bin/codesign", ["--force", "--sign", "-", apple], stage],
      [pinnedBun, ["build", ...compileFlags, local("apps/desktop-tauri2/sidecar/main.ts"), "--outfile", sidecarExecutable], {
        cwd: local("apps/desktop-tauri2/target/sidecars/"), stdio: "inherit",
      }],
      ["cargo", ["build", "--release", "--locked", "-p", "orbital-cli", "--target", cliExecutable.slice("orbital-cli-".length)], {
        cwd: local("rust/"), env: { ...process.env, CARGO_TARGET_DIR: local("apps/desktop-tauri2/target/cli-build"), MACOSX_DEPLOYMENT_TARGET: "14.0" }, stdio: "inherit",
      }],
      ["/bin/cp", [local(`apps/desktop-tauri2/target/cli-build/${cliExecutable.slice("orbital-cli-".length)}/release/orbital-cli`), cliExecutable], stage],
      ["cargo", ["tauri", ...args, "--config",
        JSON.stringify({ bundle: { externalBin: ["target/sidecars/orbital-agent-host", "target/sidecars/orbital-cli", "target/sidecars/orbital-apple-ai"] } })], {
        cwd: local("apps/desktop-tauri2/"), env: { ...process.env, CARGO_TARGET_DIR: local("apps/desktop-tauri2/target"), MACOSX_DEPLOYMENT_TARGET: "14.0" }, stdio: "inherit",
      }],
      ...(mode === "make" ? ["sign-local", "verify-bundle"].map((script) => [process.execPath, [
        local(`scripts/tauri2/${script}.mjs`),
        local("apps/desktop-tauri2/target/release/bundle/macos/Orbital Studio Tauri 2.app"),
      ], { cwd: local("apps/desktop-tauri2/"), stdio: "inherit" }]) : []),
    ]);
  }
});

test("stops before CLI launch on asset build failure or unknown modes", () => {
  const fail = () => assert.fail("Tauri CLI started");
  const checkCargo = () => "tauri-cli 2.13.0";
  assert.throws(() => launch("dev", checkCargo, () => { throw new Error("asset build failed"); }, undefined, false, resolveCompiler), /asset build failed/);
  assert.throws(() => launch("dev", checkCargo, fail, fail, false, () => { throw new Error("invalid cache"); }), /invalid cache/);
  assert.throws(() => launch("constructor", fail, fail), /Expected a Tauri command/);
});

test("refuses to sign without the Apple AI helper", { skip: process.platform !== "darwin" }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "orbital-sign-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(dir, "Fixture.app");
  const contents = join(app, "Contents");
  const binaries = join(contents, "MacOS");
  mkdirSync(binaries, { recursive: true });
  writeFileSync(join(contents, "Info.plist"),
    "<plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>studio.orbital.editor</string></dict></plist>");
  for (const name of ["orbital-agent-host", "orbital-cli"]) writeFileSync(join(binaries, name), "");
  const result = spawnSync(process.execPath, [local("scripts/tauri2/sign-local.mjs"), app], { encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Tauri 2 sidecar is missing: .*orbital-apple-ai/);
});

test("stages the smoke bundle separately and builds only its fixture frontend", () => {
  const base = JSON.parse(readFileSync(local("apps/desktop-tauri2/tauri.conf.json"), "utf8"));
  assert.equal(base.identifier, "studio.orbital.editor");
  assert.equal(base.productName, "Orbital Studio Tauri 2");
  assert.equal(base.app.windows[0].title, "Orbital Studio");
  assert.equal(base.bundle.macOS.minimumSystemVersion, "14.0");
  const calls = [];
  launch("smoke", (file, args, options) => {
    calls.push({ file, args, options });
    return "tauri-cli 2.13.0";
  }, (args) => calls.push({ file: "npm", args }), () => {}, false, resolveCompiler);
  const vite = calls.find(({ args }) => args.includes("vite"));
  assert.ok(vite.args.includes(local("scripts/tauri2/vite.smoke.config.ts")));
  assert.ok(vite.args.includes("--outDir=../desktop-tauri2/target/smoke/web"));
  const cargo = calls.find(({ args }) => args.includes("packaged-smoke"));
  assert.equal(cargo.options.env.CARGO_TARGET_DIR, local("apps/desktop-tauri2/target/smoke"));
  assert.equal(cargo.options.env.MACOSX_DEPLOYMENT_TARGET, "14.0");
  assert.ok(cargo.args.includes("--no-sign"));
  const config = JSON.parse(cargo.args.at(-1));
  assert.equal(config.identifier, "studio.orbital.editor.smoke");
  assert.equal(config.build.frontendDist, "target/smoke/web");
  assert.equal(config.app.windows[0].incognito, true);
  assert.equal(config.bundle.macOS.infoPlist, null);
  assert.ok(config.bundle.externalBin.every((path) => path.startsWith("target/smoke/sidecars/")));
  assert.deepEqual(calls.filter(({ args }) => args.includes("--define")), [{
    file: pinnedBun,
    args: ["build", ...compileFlags, "--define", "ORBITAL_TAURI2_SMOKE=true", local("apps/desktop-tauri2/sidecar/main.ts"), "--outfile", sidecarExecutable],
    options: { cwd: local("apps/desktop-tauri2/target/smoke/sidecars"), stdio: "inherit" },
  }]);
  assert.deepEqual(calls.filter(({ file }) => file === pinnedBun).map(({ args }) => args.at(-1)),
    [sidecarExecutable]);
  assert.deepEqual(calls.find(({ args }) => args.includes("orbital-cli")).args.slice(-2), ["--features", "smoke"]);
  assert.equal(calls.at(-1).args.at(-1), "--smoke");
});

test("defaults to Tauri 2 and keeps the explicit desktop routes", () => {
  assert.equal(scripts["dev:desktop:tauri2"], "node scripts/tauri2/launch.mjs dev");
  assert.equal(scripts["build:desktop:tauri2"], "node scripts/tauri2/launch.mjs build");
  assert.equal(scripts["make:tauri2"], "node scripts/tauri2/launch.mjs make");
  assert.equal(scripts.dev, "npm run dev:desktop");
  assert.equal(scripts["dev:desktop"], "node scripts/tauri2/launch.mjs dev");
  assert.equal(scripts["build:desktop"], "node scripts/tauri2/launch.mjs build");
  assert.equal(scripts.make, "node scripts/tauri2/launch.mjs make");
  assert.equal(scripts["dev:desktop:electron"], "node scripts/dev-desktop.mjs");
  assert.equal(scripts["build:desktop:electron"], "npm run build --workspace=@diffusionstudio/desktop");
  assert.equal(scripts["make:electron"], "npm run make --workspace=@diffusionstudio/desktop");
  assert.equal(scripts["dev:web_v1"], "npm run dev --workspace=@diffusionstudio/web");
  assert.equal(scripts.build, "npm run build:desktop");
  assert.equal(scripts["build:web_v1"], "npm run build --workspace=@diffusionstudio/web");
});

test("cutover changes the bundle, scheme and bundled CLI only after explicit opt-in", () => {
  const calls = [];
  const run = (file, args, options) => {
    calls.push({ file, args, options });
    return "tauri-cli 2.13.0";
  };
  launch("make", run, () => {}, () => {}, true, resolveCompiler);
  const cargo = calls.find(({ args }) => args.includes("custom-protocol,electron-cutover"));
  assert.ok(cargo.args.includes("--no-sign"));
  const config = JSON.parse(cargo.args.at(-1));
  assert.equal(config.productName, "Diffusion Studio");
  assert.equal(config.identifier, "studio.diffusion.editor");
  assert.equal(config.app.windows[0].title, "Diffusion Studio");
  assert.match(readFileSync(local(`apps/desktop-tauri2/${config.bundle.macOS.infoPlist}`), "utf8"), /<string>diffusion<\/string>/);
  assert.match(readFileSync(local("apps/desktop-tauri2/src/auth.plist"), "utf8"), /<string>orbital-tauri2<\/string>/);
  assert.ok(calls.some(({ args }) => args.includes("ORBITAL_TAURI2_CUTOVER=true")));
  assert.deepEqual(calls.filter(({ file }) => file === pinnedBun).map(({ args }) => args.at(-1)),
    [sidecarExecutable]);
  assert.equal(cargo.options.env.MACOSX_DEPLOYMENT_TARGET, "14.0");
  assert.deepEqual(calls.find(({ args }) => args.includes("orbital-cli")).args.slice(-2), ["--features", "cutover"]);
  assert.equal(calls.at(-1).args.at(-1), "--cutover");
  assert.throws(() => launch("smoke", run, () => {}, () => {}, true), /requires make/);
});
