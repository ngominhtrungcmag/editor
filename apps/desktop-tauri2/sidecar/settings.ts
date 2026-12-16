/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { constants, type BigIntStats } from "node:fs";
import { access, lstat, mkdir, open, readFile, readlink, realpath, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { AGENT_TARGETS, sameCommand, type ServerEntry } from "../../desktop/src/mcp-config";
import { SERVER_NAME, readServer, removeServer, upsertServer } from "./mcp-config";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

const bundle = "Orbital Studio Tauri 2.app";
const cliLocation = `${bundle}/Contents/MacOS/orbital-cli`;
const configLimit = 2 * 1024 * 1024;
const run = promisify(execFile);

function sameNode(left: BigIntStats, right: BigIntStats) {
  return left.dev === right.dev && left.ino === right.ino;
}

function unchanged(left: BigIntStats, right: BigIntStats) {
  return sameNode(left, right) && left.mode === right.mode && left.size === right.size &&
    left.uid === right.uid && left.gid === right.gid &&
    left.ctimeNs === right.ctimeNs && left.mtimeNs === right.mtimeNs;
}

async function hasPlainAccess(path: string, info: BigIntStats) {
  const { stdout, stderr } = await run("/bin/ls", ["-ldneb", path], { timeout: 1000, maxBuffer: 4096 });
  // Atomic replacement would discard extended attributes on the original inode.
  return !stderr && /^-.{9}  /.test(stdout) && stdout.endsWith("\n") &&
    stdout.indexOf("\n") === stdout.length - 1 &&
    unchanged(info, await lstat(path, { bigint: true }));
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

async function repairExisting(path: string, link: boolean, replacement: (text: string) => Promise<string | null>) {
  const parent = dirname(path);
  const dir = await directory(parent);
  const before = await snapshot(path, link);
  const next = await replacement(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(before.data));
  if (next === null || (!link && !await hasPlainAccess(path, before.info)) ||
    !sameNode(dir, await directory(parent))) return false;

  const staged = join(parent, `.orbital-repair-${randomUUID()}`);
  const file = link ? null : await open(staged, "wx", 0o600);
  if (link) await symlink(next, staged);
  try {
    if (file) {
      const info = await file.stat({ bigint: true });
      if (info.uid !== before.info.uid || info.gid !== before.info.gid ||
        !await hasPlainAccess(staged, info)) return false;
      await file.writeFile(next);
      await file.chmod(Number(before.info.mode & 0o777n));
      await file.sync();
    }
    const stagedEntry = await snapshot(staged, link);
    if (file && (stagedEntry.info.mode !== before.info.mode ||
      stagedEntry.info.uid !== before.info.uid || stagedEntry.info.gid !== before.info.gid ||
      !await hasPlainAccess(staged, stagedEntry.info))) return false;
    const current = await snapshot(path, link);
    if (!stagedEntry.data.equals(Buffer.from(next)) ||
      !unchanged(stagedEntry.info, await lstat(staged, { bigint: true }))) return false;
    if (!unchanged(before.info, current.info) || !current.data.equals(before.data) ||
      !sameNode(dir, await directory(parent))) return false;
    // A writer outside the app can still race the final check and rename.
    await rename(staged, path);
    return true;
  } finally {
    await file?.close();
    const currentDir = await directory(parent).catch(() => null);
    if (currentDir && sameNode(dir, currentDir)) await unlink(staged).catch(() => {});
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
      ["CFBundleIdentifier", "studio.diffusion.orbital.tauri2"],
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
  ["diffusion-tauri2", "dapi-tauri2"].map((name) => join(home, ".local", "bin", name));

export async function desktopSettings({ channel, data, binary, executable, home = homedir() }: {
  channel: string;
  data: unknown;
  binary: string;
  executable?: string;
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
  const configEntry = (id: string): ServerEntry => {
    if (id === "opencode2") return { type: "local", command: [binary, "mcp"] };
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
