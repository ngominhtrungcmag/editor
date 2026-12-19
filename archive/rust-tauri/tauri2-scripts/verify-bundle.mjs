/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { spawnSync } from "node:child_process";
import { closeSync, constants, lstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { basename, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cutoverIdentifier, identifier as defaultIdentifier, smokeIdentifier } from "./launch.mjs";

const { bundle } = JSON.parse(readFileSync(new URL("../../apps/desktop-tauri2/tauri.conf.json", import.meta.url), "utf8"));
const resources = [...Object.values(bundle.resources), basename(bundle.icon.find((icon) => icon.endsWith(".icns")))];
const main = "orbital-desktop-tauri2";
const executables = [main, "orbital-agent-host", "orbital-cli", "orbital-apple-ai"];
const architectures = ["arm64", "x86_64"];
const minimumMacOS = "14.0";
const machMagic = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xcafebabf, 0xbebafeca, 0xbfbafeca]);
const developerId = "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists";
const teamIdPattern = /^[A-Z0-9]{10}$/;

function run(tool, args, input) {
  const result = spawnSync(`/usr/bin/${tool}`, args, {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    input,
    maxBuffer: 4 * 1024 * 1024,
    timeout: 30_000,
  });
  if (result.error) throw new Error(`${tool} could not run (${result.error.code})`);
  if (result.status !== 0) throw new Error(`${tool} failed (${result.status ?? result.signal})`);
  return result;
}

function hasMachMagic(path) {
  const header = Buffer.alloc(4);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    return readSync(fd, header, 0, header.length, 0) === header.length && machMagic.has(header.readUInt32BE());
  } finally {
    closeSync(fd);
  }
}

function version(value) {
  return typeof value === "string" && /^\d{1,5}(?:\.\d{1,5}){0,2}$/.test(value) && value.split(".").map(Number);
}

function newerThan(actual, declared) {
  for (let i = 0; i < 3; i++) {
    const difference = (actual[i] ?? 0) - (declared[i] ?? 0);
    if (difference) return difference > 0;
  }
  return false;
}

function systemPath(path) {
  return path && !/[\x00-\x1f\x7f]/.test(path) && posix.normalize(path) === path &&
    /^\/(?:usr\/lib|System\/Library)(?:\/|$)/.test(path);
}

function inspectSlice(output, arch, minimum, report) {
  const header = output.match(/^\s*MH_MAGIC_64\s+(\S+)\s+\S+\s+\S+\s+EXECUTE\s+(\d+)\s/m);
  const [, ...commands] = output.split(/^Load command \d+\s*$/m);
  if (!header || header[1].toLowerCase() !== arch || commands.length !== Number(header[2])) {
    throw new Error("expected a Mach-O executable with readable load commands");
  }

  const minimums = [];
  for (const command of commands) {
    const type = command.match(/^\s*cmd (LC_\w+)\s*$/m)?.[1];
    if (!type) throw new Error("unreadable Mach-O load command");
    if (type === "LC_BUILD_VERSION") {
      const platform = command.match(/^\s*platform\s+(\S+)\s*$/m)?.[1];
      if (!/^(1|macos)$/i.test(platform ?? "")) report("Mach-O platform is outside macOS");
      minimums.push(command.match(/^\s*minos\s+(\S+)\s*$/m)?.[1]);
    } else if (type === "LC_VERSION_MIN_MACOSX") {
      minimums.push(command.match(/^\s*version\s+(\S+)\s*$/m)?.[1]);
    } else if (type.startsWith("LC_VERSION_MIN_") || type === "LC_DYLD_ENVIRONMENT") {
      report(`unexpected ${type}`);
    } else if (/^LC_(?:(?:LOAD(?:_WEAK|_UPWARD)?|REEXPORT|LAZY_LOAD)_DYLIB|RPATH|LOAD_DYLINKER)$/.test(type)) {
      const payload = command.trim().split("\n").slice(2).map((line) => line.trim());
      const fields = /_DYLIB$/.test(type) ? ["time stamp", "current version", "compatibility version"] : [];
      const kind = type === "LC_RPATH" ? "path " : "name ";
      const path = payload.length === 1 + fields.length &&
        fields.every((field, index) => payload[index + 1].startsWith(`${field} `)) &&
        payload[0].startsWith(kind) && payload[0].slice(kind.length).match(/^(.+) \(offset \d+\)$/)?.[1];
      if (type === "LC_LOAD_DYLINKER" ? path !== "/usr/lib/dyld" : !systemPath(path)) {
        report(`nonportable ${type} ${JSON.stringify(path || "")}`);
      }
    }
  }
  if (minimums.length !== 1 || !version(minimums[0])) {
    report("expected one valid macOS deployment target");
  } else if (version(minimum) && newerThan(version(minimums[0]), version(minimum))) {
    report(`minos ${minimums[0]} exceeds plist minimum ${minimum}`);
  } else if (newerThan(version(minimums[0]), version(minimumMacOS))) {
    report(`minos ${minimums[0]} exceeds macOS ${minimumMacOS}`);
  }
}

export function verifyBundle(path, { smoke = false, cutover = false, distribution = false, teamId } = {}, invoke = run) {
  if (distribution && (typeof teamId !== "string" || !teamIdPattern.test(teamId))) {
    return { issues: ["distribution: requires --team-id with 10 uppercase ASCII letters or digits"], signature: undefined };
  }
  if (smoke && cutover) return { issues: ["conflicting bundle identities"], signature: undefined };
  const app = resolve(path);
  if (/[\x00-\x1f\x7f]/.test(app)) throw new Error("app path contains a control character");
  const contents = join(app, "Contents");
  const paths = executables.map((name) => join(contents, "MacOS", name));
  const plistPath = join(contents, "Info.plist");
  const identifier = smoke ? smokeIdentifier : cutover ? cutoverIdentifier : defaultIdentifier;
  const issues = [];
  const files = new Map();
  const signatures = new Set();
  const teams = new Set();
  let safeTree = true;
  const report = (path, message) => issues.push(`${path}: ${message}`);
  const inspect = (label, check) => {
    try {
      return check();
    } catch (error) {
      report(label, error.message);
    }
  };

  function walk(path, label) {
    const entry = lstatSync(path);
    if (/\.asar(?:\.unpacked)?$|^Electron Framework\.framework$/i.test(basename(path))) {
      report(label, "unexpected Electron payload");
    }
    if (entry.isDirectory()) {
      for (const child of readdirSync(path)) {
        const item = join(path, child);
        inspect(JSON.stringify(relative(app, item)), () => walk(item, JSON.stringify(relative(app, item))));
      }
    } else if (entry.isSymbolicLink()) {
      safeTree = false;
      report(label, "symlink");
    } else if (entry.isFile()) {
      const executable = Boolean(entry.mode & 0o111);
      const mach = hasMachMagic(path);
      files.set(path, { executable, mach, size: entry.size });
      if (!paths.includes(path) && (executable || mach)) report(label, "unexpected executable or Mach-O");
    } else {
      safeTree = false;
      report(label, "unexpected file type");
    }
  }

  inspect("app", () => {
    if (!app.endsWith(".app") || !lstatSync(app).isDirectory()) throw new Error("expected a real .app directory");
    walk(app, "app");
  });

  for (const name of resources) {
    if (!files.get(join(contents, "Resources", name))?.size) report(name, "missing or empty bundle resource");
  }

  const plist = inspect("Info.plist", () => {
    if (!files.has(plistPath)) throw new Error("missing regular Info.plist");
    const { stdout } = invoke("plutil", ["-convert", "json", "-o", "-", plistPath]);
    const info = JSON.parse(stdout);
    const manifest = readFileSync(new URL("../../apps/desktop-tauri2/Cargo.toml", import.meta.url), "utf8");
    const expectedVersion = manifest.match(/^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m)?.[1];
    if (!expectedVersion) throw new Error("could not read the Tauri package version");
    for (const [key, expected] of Object.entries({
      CFBundlePackageType: "APPL",
      CFBundleIdentifier: identifier,
      CFBundleExecutable: main,
      CFBundleShortVersionString: expectedVersion,
      CFBundleVersion: expectedVersion,
    })) {
      if (info[key] !== expected) report("Info.plist", `expected ${key}=${expected}`);
    }
    const urlTypes = info.CFBundleURLTypes;
    const expectedScheme = cutover ? "diffusion" : "orbital-tauri2";
    if (smoke ? urlTypes !== undefined :
      !Array.isArray(urlTypes) || urlTypes.length !== 1 ||
      urlTypes[0]?.CFBundleURLName !== `${identifier}.auth` || urlTypes[0].CFBundleTypeRole !== "Viewer" ||
      !Array.isArray(urlTypes[0].CFBundleURLSchemes) || urlTypes[0].CFBundleURLSchemes.length !== 1 ||
      urlTypes[0].CFBundleURLSchemes[0] !== expectedScheme) {
      report("Info.plist", smoke ? "expected no URL scheme" : `expected only the ${expectedScheme} URL scheme`);
    }
    if (info.LSMinimumSystemVersion !== minimumMacOS) {
      report("Info.plist", `invalid LSMinimumSystemVersion, expected ${minimumMacOS}`);
    }
    const overrides = info.LSMinimumSystemVersionByArchitecture;
    if (overrides !== undefined && (!overrides || typeof overrides !== "object" || Array.isArray(overrides) ||
      Object.entries(overrides).some(([arch, value]) => !architectures.includes(arch) || !version(value)))) {
      report("Info.plist", "invalid LSMinimumSystemVersionByArchitecture");
    } else if (overrides) {
      for (const [arch, value] of Object.entries(overrides)) {
        if (newerThan(version(value), version(minimumMacOS))) {
          report("Info.plist", `LSMinimumSystemVersionByArchitecture ${arch} exceeds macOS ${minimumMacOS}`);
        }
      }
    }
    return info;
  });

  function inspectSignature(path, label, arch) {
    const args = ["--architecture", arch];
    const { stdout, stderr } = invoke("codesign", ["--display", "--verbose=4", "--entitlements", "-", "--xml", ...args, path]);
    if (/^warning:.*entitlements/im.test(stderr)) throw new Error("codesign could not read valid entitlements");
    const entitlements = stdout.trim()
      ? JSON.parse(invoke("plutil", ["-convert", "json", "-o", "-", "-"], stdout).stdout)
      : {};
    if (entitlements["com.apple.security.get-task-allow"] || entitlements["get-task-allow"]) {
      report(label, "get-task-allow entitlement is enabled");
    }
    if (path === app && !stderr.split("\n").includes(`Identifier=${identifier}`)) {
      report(label, "unexpected signed app identifier");
    }
    if (/^Signature=adhoc\r?$/m.test(stderr)) {
      signatures.add("ad hoc");
      return;
    }
    const team = stderr.match(/^TeamIdentifier=([A-Z0-9]{10})\r?$/m)?.[1];
    if (!team) throw new Error("missing Developer ID Team Identifier");
    if (distribution && team !== teamId) report(label, `expected Developer ID Team Identifier ${teamId}, found ${team}`);
    const expectedTeam = distribution ? teamId : team;
    try {
      invoke("codesign", ["--verify", "--strict", ...args, "-R", `=${developerId} and certificate leaf[subject.OU] = "${expectedTeam}"`, path]);
    } catch (error) {
      throw new Error(`Developer ID Application requirement failed (${error.message})`);
    }
    teams.add(team);
    signatures.add("Developer ID");
    const flags = stderr.match(/^CodeDirectory .* flags=0x[\da-f]+\(([^)]*)\)/mi)?.[1];
    if (!flags?.split(",").includes("runtime")) report(label, "missing hardened runtime");
    const timestamp = stderr.match(/^Timestamp=([^\r\n]*)/m)?.[1].trim();
    if (!timestamp) report(label, "missing secure timestamp");
  }

  let mainArchs;
  for (const [index, binary] of paths.entries()) {
    const label = executables[index];
    const file = files.get(binary);
    if (!file?.mach || !file.executable) {
      report(label, file ? "expected an executable Mach-O file" : "missing regular executable");
      continue;
    }
    inspect(`${label} signature`, () => invoke("codesign", ["--verify", "--strict", "--all-architectures", binary]));
    const slices = inspect(label, () => {
      const value = invoke("lipo", ["-archs", binary]).stdout.trim().split(/\s+/);
      if (new Set(value).size !== value.length || value.some((arch) => !architectures.includes(arch))) {
        throw new Error("expected only arm64 and/or x86_64 slices");
      }
      return value.sort().join(" ");
    });
    if (!slices) continue;
    if (index === 0) mainArchs = slices;
    else if (mainArchs && slices !== mainArchs) report(label, `architectures ${slices} differ from main (${mainArchs})`);
    for (const arch of slices.split(" ")) {
      const slice = `${label} [${arch}]`;
      const minimum = plist?.LSMinimumSystemVersionByArchitecture?.[arch] ?? plist?.LSMinimumSystemVersion;
      inspect(slice, () => inspectSlice(invoke("otool", ["-arch", arch, "-hv", "-l", binary]).stdout,
        arch, minimum, (message) => report(slice, message)));
      inspect(`${slice} signature`, () => inspectSignature(binary, slice, arch));
    }
  }

  if (safeTree && files.has(paths[0]) && files.has(plistPath)) {
    inspect("app deep signature", () => invoke("codesign", ["--verify", "--deep", "--strict", "--all-architectures", app]));
    for (const arch of mainArchs?.split(" ") ?? []) {
      inspect(`app [${arch}] signature`, () => inspectSignature(app, `app [${arch}]`, arch));
    }
  }
  if (signatures.size !== 1) report("signatures", "expected all ad hoc or all Developer ID signatures");
  if (teams.size > 1) report("signatures", "inconsistent Developer ID teams");
  if (distribution && (smoke || !signatures.has("Developer ID"))) {
    report("distribution", "requires the release identifier and Developer ID Application signatures");
  }
  return { issues, signature: [...signatures][0] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [path, ...flags] = process.argv.slice(2);
    const teamIndex = flags.indexOf("--team-id");
    const [, teamId] = teamIndex < 0 ? [] : flags.splice(teamIndex, 2);
    const distribution = flags.includes("--distribution");
    if (process.platform !== "darwin" || !path?.endsWith(".app") ||
      (teamIndex >= 0 && (!distribution || teamId === undefined)) ||
      new Set(flags).size !== flags.length || flags.some((flag) => !["--smoke", "--cutover", "--distribution"].includes(flag))) {
      throw new Error("Usage on macOS: node scripts/tauri2/verify-bundle.mjs <.app> [--smoke|--cutover] [--distribution --team-id TEAMID]");
    }
    const result = verifyBundle(path, { smoke: flags.includes("--smoke"), cutover: flags.includes("--cutover"), distribution, teamId });
    if (result.issues.length) throw new Error(result.issues.join("\n"));
    console.log(result.signature === "ad hoc" ? "Offline ad hoc preflight passed (local use only)."
      : "Offline Developer ID preflight passed. Notarization and Gatekeeper were outside this check.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
