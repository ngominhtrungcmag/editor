/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyBundle } from "./verify-bundle.mjs";

const main = "orbital-desktop-tauri2";
const binaries = [main, "orbital-agent-host", "orbital-cli", "orbital-apple-ai"];
const id = "studio.orbital.editor";
const teamId = "ABCD123456";
const appVersion = readFileSync(new URL("../../apps/desktop-tauri2/Cargo.toml", import.meta.url), "utf8")
  .match(/^version = "([^"]+)"/m)[1];
const header = Buffer.from("feedfacf", "hex");
const build = (version = "14.0") => `cmd LC_BUILD_VERSION\ncmdsize 32\nplatform 1\nminos ${version}`;
const dependency = (path) =>
  `cmd LC_LOAD_WEAK_DYLIB\ncmdsize 56\nname ${path} (offset 24)\ntime stamp 2\ncurrent version 1.0\ncompatibility version 1.0`;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "s19-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const app = join(dir, "Orbital Studio Tauri 2.app");
  const macOS = join(app, "Contents", "MacOS");
  const resources = join(app, "Contents", "Resources");
  mkdirSync(macOS, { recursive: true });
  const config = JSON.parse(readFileSync(new URL("../../apps/desktop-tauri2/tauri.conf.json", import.meta.url), "utf8"));
  for (const name of ["icon.icns", ...Object.values(config.bundle.resources)]) {
    const path = join(resources, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "resource");
  }
  writeFileSync(join(app, "Contents", "Info.plist"), "");
  for (const name of binaries) writeFileSync(join(macOS, name), header, { mode: 0o755 });
  const plist = {
    CFBundlePackageType: "APPL",
    CFBundleIdentifier: id,
    CFBundleURLTypes: [{
      CFBundleURLName: `${id}.auth`,
      CFBundleTypeRole: "Viewer",
      CFBundleURLSchemes: ["orbital-tauri2"],
    }],
    CFBundleExecutable: main,
    CFBundleShortVersionString: appVersion,
    CFBundleVersion: appVersion,
    LSMinimumSystemVersion: "14.0",
  };
  const calls = [];
  const mock = {
    archs: () => "x86_64 arm64",
    commands: () => [build(), dependency("/usr/lib/libSystem.B.dylib")],
    signature: (name) => `Identifier=${name === basename(app) ? plist.CFBundleIdentifier : name}\nSignature=adhoc`,
    verify: () => {},
    entitlements: () => "",
  };

  function invoke(tool, args, input) {
    calls.push([tool, ...args]);
    const name = basename(args.at(-1));
    const arch = args[args.indexOf(tool === "otool" ? "-arch" : "--architecture") + 1];
    if (tool === "plutil") return { stdout: input ?? JSON.stringify(plist) };
    if (tool === "lipo") return { stdout: mock.archs(name) };
    if (tool === "otool") {
      const commands = mock.commands(name, arch);
      return { stdout: `MH_MAGIC_64 ${arch.toUpperCase()} ALL 0x00 EXECUTE ${commands.length} 100 FLAGS\n` +
        commands.map((command, index) => `Load command ${index}\n${command}\n`).join("") };
    }
    assert.equal(tool, "codesign");
    if (args.includes("--verify")) return mock.verify(name, args);
    assert.equal(args[0], "--display");
    return { stdout: mock.entitlements(name), stderr: mock.signature(name, arch) };
  }

  return { app, macOS, resources, plist, mock, calls, verify: (options) => verifyBundle(app, options, invoke) };
}

test("accepts matching universal ad hoc slices for local preflight and verifies all signatures", (t) => {
  const { app, macOS, mock, calls, verify } = fixture(t);
  mock.commands = (_, arch) => arch === "x86_64"
    ? ["cmd LC_VERSION_MIN_MACOSX\ncmdsize 16\nversion 10.13", dependency("/usr/lib/libSystem.B.dylib")]
    : [build()];
  assert.deepEqual(verify(), { issues: [], signature: "ad hoc" });
  for (const name of binaries) {
    assert.ok(calls.some((call) => call.join("|") ===
      ["codesign", "--verify", "--strict", "--all-architectures", join(macOS, name)].join("|")));
  }
  assert.ok(calls.some((call) => call.join("|") ===
    ["codesign", "--verify", "--deep", "--strict", "--all-architectures", app].join("|")));
  assert.match(verify({ distribution: true, teamId }).issues.join("\n"), /distribution: requires the release identifier/);
});

test("rejects invalid plist, missing helper, symlinks and hidden binaries", (t) => {
  const { macOS, resources, plist, verify } = fixture(t);
  Object.assign(plist, {
    CFBundleIdentifier: "example.other",
    CFBundleExecutable: "../unapproved",
    CFBundleVersion: true,
    CFBundleShortVersionString: "999.0.0",
    LSMinimumSystemVersion: "later",
  });
  unlinkSync(join(macOS, "orbital-apple-ai"));
  symlinkSync(join(macOS, main), join(resources, "link"));
  writeFileSync(join(resources, "payload.dat"), header);
  writeFileSync(join(resources, "script"), "#!/bin/sh", { mode: 0o755 });
  const issues = verify().issues.join("\n");
  for (const expected of [
    /expected CFBundleIdentifier/, /expected CFBundleExecutable/, /expected CFBundleVersion/,
    /expected CFBundleShortVersionString/, /invalid LSMinimumSystemVersion/, /orbital-apple-ai: missing/,
    /link": symlink/, /payload.dat": unexpected executable or Mach-O/, /script": unexpected executable or Mach-O/,
  ]) assert.match(issues, expected);
});

test("checks minimums, platform, dependency paths and signatures for each slice", (t) => {
  const { app, plist, mock, verify } = fixture(t);
  plist.LSMinimumSystemVersionByArchitecture = { arm64: "15.0" };
  mock.archs = (name) => name === "orbital-apple-ai" ? "arm64" : "arm64 x86_64";
  mock.commands = (name, arch) => {
    if (name === main) return [build(arch === "arm64" ? "15.0" : "14.0")];
    if (arch === "arm64") return [build("15.0")];
    return [
      build("27.0").replace("platform 1", "platform 2"),
      dependency("/usr/lib/../../opt/private/evil.dylib"),
      dependency("@rpath/unbundled.dylib"),
      "cmd LC_RPATH\ncmdsize 40\npath /opt/local/lib (offset 12)",
    ];
  };
  mock.verify = (name) => {
    if (name === "orbital-cli" || name === basename(app)) throw new Error("invalid seal");
  };
  const issues = verify().issues.join("\n");
  for (const expected of [
    /\[x86_64\]: minos 27\.0 exceeds plist minimum 14\.0/, /platform is outside macOS/,
    /nonportable LC_LOAD_WEAK_DYLIB "\/usr\/lib\/\.\.\//, /nonportable LC_LOAD_WEAK_DYLIB "@rpath/,
    /nonportable LC_RPATH/, /architectures arm64 differ from main/, /orbital-cli signature: invalid seal/,
    /app deep signature: invalid seal/,
  ]) assert.match(issues, expected);
  assert.match(issues, /LSMinimumSystemVersionByArchitecture arm64 exceeds macOS 14\.0/);
  assert.match(issues, /\[arm64\]: minos 15\.0 exceeds macOS 14\.0/);
});

test("rejects either Bun executable slice above macOS 14 even when plist minimums are raised", (t) => {
  const { plist, mock, verify } = fixture(t);
  plist.LSMinimumSystemVersion = "27.0";
  plist.LSMinimumSystemVersionByArchitecture = { x86_64: "27.0" };
  mock.commands = (name, arch) => [build(
    (name === "orbital-agent-host" && arch === "arm64") ||
      (name === "orbital-cli" && arch === "x86_64") ? "27.0" : "14.0",
  )];
  assert.deepEqual(verify().issues, [
    "Info.plist: invalid LSMinimumSystemVersion, expected 14.0",
    "Info.plist: LSMinimumSystemVersionByArchitecture x86_64 exceeds macOS 14.0",
    "orbital-agent-host [arm64]: minos 27.0 exceeds macOS 14.0",
    "orbital-cli [x86_64]: minos 27.0 exceeds macOS 14.0",
  ]);
});

test("distribution requires an independently supplied Team ID before invoking any tools", (t) => {
  const { calls, verify } = fixture(t);
  for (const invalid of [undefined, null, 1234567890, "", "abcd123456", "ABCD-12345", "ABCD12345", "ABCD123456\n"]) {
    assert.match(verify({ distribution: true, teamId: invalid }).issues.join("\n"), /distribution: requires --team-id/);
  }
  assert.deepEqual(calls, []);
});

test("distribution CLI requires --team-id and passes it to the verifier", { skip: process.platform !== "darwin" }, (t) => {
  const { app } = fixture(t);
  const script = fileURLToPath(new URL("./verify-bundle.mjs", import.meta.url));
  const check = (...flags) => {
    const result = spawnSync(process.execPath, [script, join(app, "missing.app"), "--distribution", ...flags], { encoding: "utf8" });
    assert.equal(result.status, 1);
    return result.stderr;
  };
  assert.match(check(), /requires --team-id/);
  assert.match(check("--team-id", "invalid"), /requires --team-id/);
  assert.match(check("--team-id", teamId), /app: ENOENT/);
  assert.match(check("--team-id", teamId, "--team-id", teamId), /Usage on macOS/);
});

test("distribution checks the approved team, Developer ID chain, runtime and secure timestamp on every slice", (t) => {
  const { app, mock, calls, verify } = fixture(t);
  const signed = (name, team = teamId, flags = "runtime", timestamp = "Timestamp=15 déc. 2026 à 16:37:10") =>
    `Identifier=${name === basename(app) ? id : name}\nTeamIdentifier=${team}\nCodeDirectory v=20500 flags=0x10000(${flags})\n${timestamp}`;
  const options = { distribution: true, teamId };
  mock.signature = (name) => signed(name);
  assert.deepEqual(verify(options), { issues: [], signature: "Developer ID" });
  const requirements = calls.filter((call) => call.includes("-R"));
  assert.equal(requirements.length, 10);
  assert.ok(requirements.every((call) => /anchor apple generic.*100\.6\.2\.6.*100\.6\.1\.13.*ABCD123456/.test(call.at(-2))));

  calls.length = 0;
  mock.signature = (name) => signed(name, "WXYZ987654");
  assert.deepEqual(verify(options).issues, [...binaries, "app"].flatMap((name) =>
    ["arm64", "x86_64"].map((arch) =>
      `${name} [${arch}]: expected Developer ID Team Identifier ${teamId}, found WXYZ987654`)));
  const mismatchedRequirements = calls.filter((call) => call.includes("-R"));
  assert.equal(mismatchedRequirements.length, requirements.length);
  assert.ok(mismatchedRequirements.every((call) =>
    call.at(-2).endsWith(`certificate leaf[subject.OU] = "${teamId}"`)));

  for (const field of ["", "TeamIdentifier=not set\n"]) {
    mock.signature = (name, arch) => name === basename(app) && arch === "arm64"
      ? signed(name).replace(`TeamIdentifier=${teamId}\n`, field)
      : signed(name);
    assert.deepEqual(verify(options).issues, ["app [arm64] signature: missing Developer ID Team Identifier"]);
  }

  mock.signature = (name, arch) => {
    if (name === "orbital-cli" && arch === "x86_64") {
      return signed(name, "WXYZ987654", "none", "Signed Time=Dec 15, 2026 at 4:37:10 PM");
    }
    if (name === "orbital-apple-ai") return signed(name, teamId, "runtime", "Timestamp=   \r\nOtherField=value");
    return signed(name);
  };
  mock.verify = (name, args) => {
    if (name === "orbital-agent-host" && args.includes("-R")) throw new Error("Developer ID requirement failed");
  };
  mock.entitlements = (name) => name === "orbital-apple-ai" ? '{"com.apple.security.get-task-allow":true}' : "";
  const issues = verify(options).issues.join("\n");
  for (const expected of [
    /orbital-cli \[x86_64\]: expected Developer ID Team Identifier/,
    /inconsistent Developer ID teams/, /orbital-cli \[x86_64\]: missing hardened runtime/,
    /orbital-apple-ai \[arm64\]: missing secure timestamp/,
    /orbital-cli \[x86_64\]: missing secure timestamp/, /Developer ID requirement failed/, /get-task-allow/,
  ]) assert.match(issues, expected);
});

test("checks cutover and smoke identities and rejects incomplete or Electron resources", (t) => {
  const { plist, resources, verify } = fixture(t);
  plist.CFBundleIdentifier = "studio.diffusion.editor";
  assert.match(verify({ cutover: true }).issues.join("\n"), /expected only the diffusion URL scheme/);
  plist.CFBundleURLTypes[0].CFBundleURLName = "studio.diffusion.editor.auth";
  plist.CFBundleURLTypes[0].CFBundleURLSchemes = ["diffusion"];
  assert.deepEqual(verify({ cutover: true }).issues, []);
  assert.match(verify().issues.join("\n"), /expected CFBundleIdentifier=studio.orbital.editor/);

  plist.CFBundleIdentifier = "studio.orbital.editor.smoke";
  assert.match(verify({ smoke: true }).issues.join("\n"), /expected no URL scheme/);
  delete plist.CFBundleURLTypes;
  assert.deepEqual(verify({ smoke: true }).issues, []);
  assert.match(verify({ smoke: true, cutover: true }).issues.join("\n"), /conflicting bundle identities/);

  unlinkSync(join(resources, "docs/INSTRUCTIONS.md"));
  writeFileSync(join(resources, "icon.icns"), "");
  writeFileSync(join(resources, "app.asar"), "archive");
  const issues = verify({ smoke: true }).issues.join("\n");
  assert.match(issues, /docs\/INSTRUCTIONS.md: missing or empty bundle resource/);
  assert.match(issues, /icon.icns: missing or empty bundle resource/);
  assert.match(issues, /app.asar": unexpected Electron payload/);
});
