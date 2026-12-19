/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { dlopen, ptr, toArrayBuffer } from "bun:ffi";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { constants, type BigIntStats } from "node:fs";
import { access, lstat, mkdir, open, readFile, readlink, realpath, rename, rmdir, symlink, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { constants as osConstants, homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { AGENT_TARGETS, sameCommand, type ServerEntry } from "../../../packages/desktop-host/src/mcp-config";
import { SERVER_NAME, bundleId, cliNames, cutover, productName, readServer, removeServer, upsertServer } from "./mcp-config";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";


const bundle = `${productName}.app`;
const cliLocation = `${bundle}/Contents/MacOS/orbital-cli`;
const configLimit = 2 * 1024 * 1024;
const run = promisify(execFile);
const loadDarwinMetadata = () => dlopen("/usr/lib/libSystem.B.dylib", {
  __error: { args: [], returns: "ptr" },
  acl_get_fd_np: { args: ["i32", "i32"], returns: "ptr" },
  acl_free: { args: ["ptr"], returns: "i32" },
  flistxattr: { args: ["i32", "ptr", "u64", "i32"], returns: "i64" },
  renameatx_np: { args: ["i32", "ptr", "i32", "ptr", "u32"], returns: "i32" },
}).symbols;
let darwinMetadata: ReturnType<typeof loadDarwinMetadata> | undefined;
const provenanceName = Buffer.from("com.apple.provenance\0");
const ACL_TYPE_EXTENDED = 0x100;
const XATTR_SHOWCOMPRESSION = 0x20;
const RENAME_SWAP = 0x00000002;
const privateDirectoryFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY;

class RegistrationConflict extends Error {}

function sameNode(left: BigIntStats, right: BigIntStats) {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameFileMetadata(left: BigIntStats, right: BigIntStats) {
  return sameNode(left, right) && left.mode === right.mode && left.size === right.size &&
    left.uid === right.uid && left.gid === right.gid && left.mtimeNs === right.mtimeNs;
}

function unchanged(left: BigIntStats, right: BigIntStats) {
  return sameFileMetadata(left, right) && left.ctimeNs === right.ctimeNs;
}

function hasReplaceableMetadata(fd: number) {
  if (process.platform !== "darwin") return false;
  const metadata = darwinMetadata ??= loadDarwinMetadata();
  const errno = new Int32Array(toArrayBuffer(metadata.__error()!, 0, 4));
  errno[0] = 0;
  const acl = metadata.acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
  if (acl !== null) {
    metadata.acl_free(acl);
    return false;
  }
  if (errno[0] !== osConstants.errno.ENOENT) return false;

  // A longer list either fills the extra byte or fails with ERANGE.
  const names = Buffer.alloc(provenanceName.length + 1, 0xff);
  const length = metadata.flistxattr(fd, ptr(names), BigInt(names.length), XATTR_SHOWCOMPRESSION);
  return length === 0n || (length === BigInt(provenanceName.length) &&
    names.subarray(0, provenanceName.length).equals(provenanceName));
}

async function hasPlainAccess(path: string, info: BigIntStats) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    return unchanged(info, await file.stat({ bigint: true })) && hasReplaceableMetadata(file.fd) &&
      unchanged(info, await lstat(path, { bigint: true }));
  } finally {
    await file.close();
  }
}

async function directory(path: string) {
  if (await realpath(path) !== path) throw new Error();
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory()) throw new Error();
  return info;
}

async function snapshot(path: string, link: boolean) {
  const info = await lstat(path, { bigint: true });
  let data: Buffer;
  if (link) {
    if (!info.isSymbolicLink()) throw new Error();
    data = await readlink(path, { encoding: "buffer" });
  } else {
    if (!info.isFile() || info.nlink !== 1n || info.size > BigInt(configLimit)) throw new Error();
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!unchanged(info, await file.stat({ bigint: true }))) throw new Error();
      data = Buffer.alloc(Number(info.size) + 1);
      const { bytesRead } = await file.read(data, 0, data.length, 0);
      if (bytesRead !== Number(info.size)) throw new Error();
      data = data.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  }
  if (!unchanged(info, await lstat(path, { bigint: true }))) throw new Error();
  return { info, data };
}

async function repairExisting(
  path: string, link: boolean, replacement: (text: string) => Promise<string | null>,
  beforeSwap?: () => Promise<void>,
) {
  const parent = dirname(path);
  const dir = await directory(parent);
  const before = await snapshot(path, link);
  const next = await replacement(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(before.data));
  if (next === null || (!link && !await hasPlainAccess(path, before.info)) ||
    !sameNode(dir, await directory(parent))) return false;

  const scratch = join(parent, `.orbital-repair-${randomUUID()}`);
  const staged = beforeSwap ? join(scratch, basename(path)) : scratch;
  if (beforeSwap) await mkdir(scratch, { mode: 0o700 });
  let file: Awaited<ReturnType<typeof open>> | undefined;
  let privateDir: Awaited<ReturnType<typeof open>> | undefined;
  let stagedInfo: BigIntStats | undefined;
  let scratchInfo: BigIntStats | undefined;
  let swapped = false;
  let preserve = false;
  try {
    if (beforeSwap) {
      privateDir = await open(scratch, privateDirectoryFlags);
      scratchInfo = await privateDir.stat({ bigint: true });
      if (scratchInfo.uid !== BigInt(process.getuid!()) || (scratchInfo.mode & 0o777n) !== 0o700n ||
        !hasReplaceableMetadata(privateDir.fd)) return false;
    }
    if (link) {
      await symlink(next, staged);
      stagedInfo = await lstat(staged, { bigint: true });
    } else {
      file = await open(staged, "wx", 0o600);
      stagedInfo = await file.stat({ bigint: true });
      if (stagedInfo.uid !== before.info.uid || stagedInfo.gid !== before.info.gid ||
        !hasReplaceableMetadata(file.fd)) return false;
      await file.writeFile(next);
      await file.chmod(Number(before.info.mode & 0o777n));
      await file.sync();
    }
    const stagedEntry = await snapshot(staged, link);
    if (file && (!unchanged(stagedEntry.info, await file.stat({ bigint: true })) ||
      stagedEntry.info.mode !== before.info.mode ||
      stagedEntry.info.uid !== before.info.uid || stagedEntry.info.gid !== before.info.gid ||
      !hasReplaceableMetadata(file.fd))) return false;
    await beforeSwap?.();
    const current = await snapshot(path, link);
    if (!stagedEntry.data.equals(Buffer.from(next)) ||
      !unchanged(stagedEntry.info, await lstat(staged, { bigint: true }))) return false;
    if (!unchanged(before.info, current.info) || !current.data.equals(before.data) ||
      !sameNode(dir, await directory(parent))) return false;
    if (!privateDir) {
      await rename(staged, path);
      return true;
    }
    const parentDir = await open(parent, privateDirectoryFlags);
    try {
      if (!scratchInfo || !sameNode(scratchInfo, await directory(scratch)) ||
        !sameNode(dir, await parentDir.stat({ bigint: true }))) return false;
      const name = Buffer.from(basename(path) + "\0");
      const metadata = darwinMetadata ??= loadDarwinMetadata();
      if (metadata.renameatx_np(privateDir.fd, ptr(name), parentDir.fd, ptr(name), RENAME_SWAP) !== 0) {
        return false;
      }
      swapped = true;
      // Swap changes ctime. Compare bytes and other metadata before deleting the displaced inode.
      preserve = true;
      const displaced = await snapshot(staged, false).catch(() => null);
      if (!displaced || !sameFileMetadata(before.info, displaced.info) ||
        !displaced.data.equals(before.data) || !await hasPlainAccess(staged, displaced.info).catch(() => false)) {
        throw new RegistrationConflict(basename(scratch));
      }
      preserve = false;
    } finally {
      await parentDir.close();
    }
    return true;
  } finally {
    const currentDir = await directory(parent).catch(() => null);
    if (!preserve && currentDir && sameNode(dir, currentDir)) {
      const currentScratch = scratchInfo && await directory(scratch).catch(() => null);
      const privateScratch = scratchInfo && currentScratch && sameNode(scratchInfo, currentScratch);
      if (!beforeSwap || privateScratch) {
        const currentStaged = await lstat(staged, { bigint: true }).catch(() => null);
        const expected = swapped ? before.info : stagedInfo;
        if (expected && currentStaged && sameNode(expected, currentStaged)) {
          await unlink(staged).catch(() => {});
        }
      }
      if (privateScratch) {
        await rmdir(scratch).catch(() => {});
      }
    }
    await privateDir?.close();
    await file?.close();
  }
}

async function staleCli(old: string, binary: string) {
  if (old === binary || !isAbsolute(old) || normalize(old) !== old ||
    old.includes("/AppTranslocation/") || !old.endsWith(`/${cliLocation}`)) return false;
  // A dangling path is eligible only when its surviving ancestor is a real directory.
  for (let path = old; path !== "/"; path = dirname(path)) {
    try {
      const info = await lstat(path);
      return path !== old && info.isDirectory() && await realpath(path) === path;
    } catch (error) {
      if (!missing(error)) return false;
    }
  }
  return false;
}

function managedCommand(text: string, target: (typeof AGENT_TARGETS)[number]): string | null {
  const object = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const config = object(target.format === "toml" ? Bun.TOML.parse(text) : JSON.parse(text));
  if (target.id === "opencode2") {
    const mcp = object(config?.mcp);
    const nested = object(mcp?.servers);
    if (nested && mcp && Object.hasOwn(nested, SERVER_NAME) && Object.hasOwn(mcp, SERVER_NAME)) return null;
    const entry = object(nested?.[SERVER_NAME] ?? mcp?.[SERVER_NAME]);
    const args = entry?.command;
    return entry?.type === "local" && Array.isArray(args) && args.length === 2 &&
      typeof args[0] === "string" && args[1] === "mcp" ? args[0] : null;
  }
  const map = object(config?.[target.format === "toml" ? "mcp_servers" : target.format]);
  const entry = object(map?.[SERVER_NAME]);
  if (!entry || typeof entry.command !== "string" || (entry.type !== undefined && entry.type !== "stdio") ||
    ["url", "httpUrl", "serverUrl"].some((key) => Object.hasOwn(entry, key)) ||
    !Array.isArray(entry.args) || entry.args.length !== 1 || entry.args[0] !== "mcp") return null;
  return entry.command;
}

async function repairDesktopSettings(binary: string, executable: string, home: string) {
  const result = { repaired: 0, failures: 0 };
  if (process.platform !== "darwin" || typeof home !== "string" || !isAbsolute(home) ||
    typeof executable !== "string" || typeof binary !== "string" ||
    !["/Applications", join(home, "Applications")].some((dir) => binary === join(dir, cliLocation)) ||
    executable !== join(dirname(binary), "orbital-desktop-tauri2")) return result;
  try {
    const plist = join(dirname(binary), "../Info.plist");
    for (const path of [executable, binary, plist]) {
      if (await realpath(path) !== path || !(await lstat(path)).isFile()) return result;
    }
    await access(binary, constants.X_OK);
    await access(executable, constants.X_OK);
    for (const [key, expected] of [
      ["CFBundleIdentifier", bundleId],
      ["CFBundleExecutable", "orbital-desktop-tauri2"],
    ]) {
      const { stdout } = await run("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist],
        { timeout: 1000, maxBuffer: 4096 });
      if (stdout.trim() !== expected) return result;
    }
  } catch {
    return result;
  }

  const repair = async (path: string, link: boolean, replace: (text: string) => Promise<string | null>) => {
    try {
      if (await repairExisting(path, link, replace)) result.repaired++;
    } catch (error) {
      if (!missing(error)) result.failures++;
    }
  };
  for (const path of cliLinks(home)) {
    await repair(path, true, async (old) =>
      await staleCli(old, binary) ? binary : null);
  }
  for (const target of AGENT_TARGETS) {
    await repair(settingsPath(home, target.config), false, async (text) => {
      const old = managedCommand(text, target);
      if (!old || !await staleCli(old, binary)) return null;
      const needle = JSON.stringify(old);
      const replacement = JSON.stringify(binary);
      // Replace the command alone, preserving bytes in the rest of the config.
      for (let offset = text.indexOf(needle), attempts = 0; offset !== -1 && attempts < 8;
        offset = text.indexOf(needle, offset + needle.length), attempts++) {
        const next = text.slice(0, offset) + replacement + text.slice(offset + needle.length);
        if (managedCommand(next, target) === binary) return next;
      }
      return null;
    });
  }
  return result;
}

const settingsPath = (home: string, path: { root: string; path: string }) =>
  join(home, path.root === "appData" ? "Library/Application Support" : "", path.path);
const cliLinks = (home: string) =>
  cliNames.map((name) => join(home, ".local", "bin", name));

type RegistrationEdit = { offset: number; before: string; after: string };

function spliceRegistration(text: string, { offset, before, after }: RegistrationEdit) {
  return text.slice(0, offset) + after + text.slice(offset + before.length);
}

// A cutover may replace only the exact Electron registration. Preserve all
// bytes outside it, including values that JSON.parse cannot round-trip.
function electronRegistrationEdit(
  text: string, target: (typeof AGENT_TARGETS)[number], entry: ServerEntry, home: string,
): RegistrationEdit | null {
  const expected = ["/Applications", join(home, "Applications")].flatMap((directory) =>
    ["Diffusion Studio", "Orbital Studio"].map((name) => target.entry({
      url: "http://127.0.0.1:3274/mcp",
      command: join(directory, `${name}.app/Contents/Resources/cli/bin/dapi`),
      args: ["mcp"],
    })));
  const same = (value: unknown, spec: ServerEntry) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const fields = value as Record<string, unknown>;
    return Object.keys(fields).length === Object.keys(spec).length &&
      Object.entries(spec).every(([key, value]) => Object.hasOwn(fields, key) &&
        JSON.stringify(fields[key]) === JSON.stringify(value));
  };
  if (target.format === "toml") {
    const value = Bun.TOML.parse(text) as { mcp_servers?: Record<string, unknown> };
    if (!expected.some((spec) => same(value.mcp_servers?.diffusion, spec))) return null;
    const tables = [...text.matchAll(/^\[mcp_servers\.diffusion\][ 	]*\r?\n[ 	]*url[ 	]*=[ 	]*"http:\/\/127\.0\.0\.1:3274\/mcp"[ 	]*(?=\r?$)/gm)];
    if (tables.length !== 1) return null;
    const edit = {
      offset: tables[0].index,
      before: tables[0][0],
      after: `[mcp_servers.diffusion]\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}`,
    };
    const destination = Bun.TOML.parse(spliceRegistration(text, edit)) as { mcp_servers?: Record<string, unknown> };
    return same(destination.mcp_servers?.diffusion, entry) ? edit : null;
  }

  const registration = (source: string): unknown => {
    let map = JSON.parse(source);
    if (target.format === "mcp.servers") {
      const mcp = map?.mcp;
      const nested = mcp?.servers;
      if (!mcp || typeof mcp !== "object" || Array.isArray(mcp) ||
        (nested != null && (typeof nested !== "object" || Array.isArray(nested)))) return undefined;
      if (Object.hasOwn(mcp, SERVER_NAME)) {
        return nested && Object.hasOwn(nested, SERVER_NAME) ? undefined : mcp[SERVER_NAME];
      }
      return nested?.[SERVER_NAME];
    }
    for (const key of target.format.split(".")) map = map?.[key];
    return map?.diffusion;
  };
  if (!expected.some((spec) => same(registration(text), spec))) return null;
  let edit: RegistrationEdit | null = null;
  for (const match of text.matchAll(/("diffusion"\s*:\s*)(\{[^{}]*\})/g)) {
    const value = JSON.parse(match[2]);
    if (!expected.some((spec) => same(value, spec))) continue;
    // JSON.parse discards duplicate keys. Verify the raw entry before journaling it.
    const compact = match[2].replace(/"(?:\\.|[^"\\])*"|\s+/g, (token) =>
      token.startsWith('"') ? JSON.stringify(JSON.parse(token)) : "");
    if (compact !== JSON.stringify(value)) continue;
    const candidate = { offset: match.index + match[1].length, before: match[2], after: JSON.stringify(entry) };
    if (!same(registration(spliceRegistration(text, candidate)), entry)) continue;
    if (edit !== null) return null;
    edit = candidate;
  }
  return edit;
}

export function replaceElectronRegistration(
  text: string, target: (typeof AGENT_TARGETS)[number], entry: ServerEntry, home: string,
): string | null {
  const edit = electronRegistrationEdit(text, target, entry, home);
  return edit && spliceRegistration(text, edit);
}

type RegistrationJournal = { binary: string; before: string };
const journalLimit = 8192;

async function readRegistrationJournal(path: string): Promise<RegistrationJournal | null> {
  const saved = await snapshot(path, false).catch((error) => {
    if (!missing(error)) throw error;
    return null;
  });
  if (!saved) return null;
  if (saved.info.uid !== BigInt(process.getuid!()) || (saved.info.mode & 0o777n) !== 0o600n ||
    saved.data.length > journalLimit) throw new Error();
  const { binary, before } = JSON.parse(saved.data.toString("utf8")) ?? {};
  if (typeof binary !== "string" || !isAbsolute(binary) || !binary.endsWith("/orbital-cli") ||
    typeof before !== "string" || before.length === 0) throw new Error();
  return { binary, before };
}

async function saveRegistrationJournal(path: string, journal: RegistrationJournal) {
  const contents = JSON.stringify(journal);
  if (Buffer.byteLength(contents) > journalLimit) throw new Error();
  const staged = `${path}-${randomUUID()}`;
  const file = await open(staged, "wx", 0o600);
  try {
    await file.writeFile(contents);
    await file.sync();
    await rename(staged, path);
  } finally {
    await file.close();
    await unlink(staged).catch((error) => {
      if (!missing(error)) throw error;
    });
  }
  const parent = await open(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
}

function restoreElectronRegistration(
  text: string, target: (typeof AGENT_TARGETS)[number], entry: ServerEntry, home: string, before: string,
): string | null {
  const original = electronRegistrationEdit(text, target, entry, home);
  if (original) return null;
  const after = target.format === "toml"
    ? `[mcp_servers.diffusion]\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}`
    : JSON.stringify(entry);
  for (let offset = text.indexOf(after); offset !== -1; offset = text.indexOf(after, offset + after.length)) {
    const restored = spliceRegistration(text, { offset, before: after, after: before });
    const verified = electronRegistrationEdit(restored, target, entry, home);
    if (verified?.offset === offset && verified.before === before && verified.after === after) return restored;
  }
  throw new Error();
}

export async function desktopSettings({ channel, data, binary, executable, profile, home = homedir() }: {
  channel: string;
  data: unknown;
  binary: string;
  executable?: string;
  profile?: string;
  home?: string;
}) {
  if (channel === "settings:repair") {
    if (data !== null || !executable) throw new Error("Invalid settings repair request.");
    return repairDesktopSettings(binary, executable, home);
  }
  const entry = { command: binary, args: ["mcp"] };
  const available = await access(binary, constants.X_OK).then(() => true, () => false);
  const bin = join(home, ".local", "bin");
  const links = cliLinks(home);
  const current = (path: string) => readlink(path).catch((error) => {
    if (missing(error) || error.code === "EINVAL") return null;
    throw error;
  });
  if (channel === "cli:status") {
    const path = (await Promise.all(links.map(async (path) =>
      await lstat(path).then(() => path, (error) => { if (!missing(error)) throw error; return null; })
    ))).find(Boolean) ?? null;
    return { installed: !!path, path, managed: !!path && await current(path) === binary, available };
  }
  if (channel === "cli:install") {
    if (!available) return { status: "error", error: "The Tauri CLI is unavailable." };
    const created: string[] = [];
    try {
      await mkdir(bin, { recursive: true });
      for (const path of links) {
        if (await current(path) === binary) continue;
        await symlink(binary, path);
        created.push(path);
      }
      return { status: "installed" };
    } catch {
      for (const path of created) {
        if (await current(path) === binary) await unlink(path);
      }
      return { status: "error", error: "Could not install the CLI in ~/.local/bin. Check for existing files or permissions." };
    }
  }
  if (channel === "cli:uninstall") {
    let removed = false;
    for (const path of links) {
      if (await current(path) !== binary) continue;
      await unlink(path);
      removed = true;
    }
    return { status: removed ? "removed" : "absent" };
  }

  const location = (path: { root: string; path: string }) =>
    settingsPath(home, path);
  const configEntry = (id: string, command = binary): ServerEntry => {
    const entry = { command, args: ["mcp"] };
    if (id === "opencode2") return { type: "local", command: [command, "mcp"] };
    if (id === "vscode" || id === "claude-code" || id === "antigravity") return { ...entry, type: "stdio" };
    return entry;
  };
  // OpenCode stores argv in command. Adapt owned entries so the shared
  // remove helper recognizes them, while retaining unrelated fields.
  const openCode = (text: string | null) => {
    const config = text?.trim() ? JSON.parse(text) : {};
    const nested = config?.mcp?.servers;
    const legacy = config?.mcp;
    const entries = [nested, legacy].filter((map) => map && Object.hasOwn(map, SERVER_NAME));
    const owns = (map: Record<string, unknown>) => {
      const value = map[SERVER_NAME] as { type?: string; command?: unknown } | null;
      return value?.type === "local" && Array.isArray(value.command) &&
        value.command.length === 2 && value.command[0] === binary && value.command[1] === "mcp";
    };
    return {
      connected: entries.length > 0 && entries.every(owns),
      conflict: entries.some((map) => !owns(map)),
      removal: () => {
        for (const map of entries) map[SERVER_NAME] = entry;
        return JSON.stringify(config);
      },
    };
  };
  const targets = AGENT_TARGETS;
  const read = (path: string) => readFile(path, "utf8").catch((error) => {
    if (!missing(error)) throw error;
    return null;
  });
  if (channel === "mcp:migrate-electron" || channel === "mcp:rollback-electron") {
    const rollback = channel === "mcp:rollback-electron";
    if (!cutover || (!rollback && !available) || !profile || !isAbsolute(profile) ||
      !Array.isArray(data) || data.length > targets.length || new Set(data).size !== data.length ||
      data.some((id) => !targets.some((target) => target.id === id))) {
      throw new Error("Invalid Electron MCP migration request.");
    }
    const dir = await directory(profile);
    if (dir.uid !== BigInt(process.getuid!()) || (dir.mode & 0o777n) !== 0o700n) throw new Error();
    const result = { added: [] as string[], removed: [] as string[], failures: [] as { id: string; error: string }[] };
    for (const target of targets.filter((target) => data.includes(target.id))) {
      try {
        const path = location(target.config);
        const journalPath = join(profile, `.electron-mcp-${target.id}.json`);
        const saved = await readRegistrationJournal(journalPath);
        if (rollback && !saved) throw new Error();
        let journal: RegistrationJournal | undefined;
        let unchanged = false;
        const replaced = await repairExisting(path, false, async (text) => {
          if (rollback && saved) {
            const restored = restoreElectronRegistration(text, target, configEntry(target.id, saved.binary), home, saved.before);
            unchanged = restored === null;
            return restored;
          }
          const entry = configEntry(target.id);
          const edit = electronRegistrationEdit(text, target, entry, home);
          if (!edit) {
            unchanged = saved?.binary === binary &&
              restoreElectronRegistration(text, target, entry, home, saved.before) !== null;
            return null;
          }
          if (saved && (saved.binary !== binary || saved.before !== edit.before)) throw new Error();
          if (!saved) journal = { binary, before: edit.before };
          return spliceRegistration(text, edit);
        }, async () => {
          if (journal) {
            if (!sameNode(dir, await directory(profile))) throw new Error();
            await saveRegistrationJournal(journalPath, journal);
          }
        });
        if (!unchanged && !replaced) throw new Error();
        (rollback ? result.removed : result.added).push(target.id);
      } catch (error) {
        result.failures.push({ id: target.id, error: error instanceof RegistrationConflict
          ? `Concurrent changes were preserved in the private ${error.message} directory next to this configuration. Merge those changes before retrying.`
          : rollback
          ? "Restore this agent’s Electron registration manually or restore its migrated entry and retry."
          : "Existing registration could not be migrated safely." });
      }
    }
    return result;
  }
  if (channel === "mcp:status") {
    return { url: "", agents: await Promise.all(targets.map(async (target) => {
      const config = location(target.config);
      const text = await read(config);
      const registered = readServer(text, target.format);
      const connected = target.id === "opencode2"
        ? (() => { try { return openCode(text).connected; } catch { return false; } })()
        : !!registered && sameCommand(registered, entry);
      return {
        id: target.id, label: target.label, config,
        detected: await access(location(target.marker)).then(() => true, () => false),
        connected,
        unavailable: !available ? "The Tauri MCP command is unavailable." : null,
      };
    })) };
  }
  if (channel !== "mcp:apply" || !data || typeof data !== "object") throw new Error();
  const { add, remove } = data as { add?: unknown; remove?: unknown };
  const valid = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.length <= targets.length &&
    ids.every((id) => targets.some((target) => target.id === id));
  if (!valid(add) || !valid(remove) || new Set([...add, ...remove]).size !== add.length + remove.length) throw new Error();
  const result = { added: [] as string[], removed: [] as string[], failures: [] as { id: string; error: string }[] };
  for (const id of [...add, ...remove]) {
    const target = targets.find((target) => target.id === id)!;
    const path = location(target.config);
    try {
      const text = await read(path);
      const registered = readServer(text, target.format);
      const local = id === "opencode2" ? openCode(text) : null;
      if (local?.conflict || (registered && !sameCommand(registered, entry))) throw new Error();
      const adding = add.includes(id);
      if (adding && !available) throw new Error();
      const next = adding
        ? upsertServer(text, target.format, configEntry(id))
        : removeServer(local?.removal() ?? text, target.format);
      if (next !== null && next !== text) {
        await mkdir(dirname(path), { recursive: true });
        const staged = join(dirname(path), `.orbital-mcp-${randomUUID()}`);
        await writeFile(staged, next, { flag: "wx", mode: 0o600 });
        try {
          if ((await read(path)) !== text) throw new Error();
          await rename(staged, path);
        } finally {
          await unlink(staged).catch(() => {});
        }
      }
      (adding ? result.added : result.removed).push(id);
    } catch {
      result.failures.push({ id, error: "Could not update the agent configuration." });
    }
  }
  return result;
}
