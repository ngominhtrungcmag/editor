/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { constants } from "node:fs";
import { access, lstat, mkdir, readFile, readlink, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { AGENT_TARGETS, SERVER_NAME, readServer, removeServer, sameCommand, upsertServer, type ServerEntry } from "../../desktop/src/mcp-config";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export async function desktopSettings({ channel, data, binary, home = homedir() }: {
  channel: string;
  data: unknown;
  binary: string;
  home?: string;
}) {
  const entry = { command: binary, args: ["mcp"] };
  const available = await access(binary, constants.X_OK).then(() => true, () => false);
  const bin = join(home, ".local", "bin");
  const links = ["diffusion", "dapi"].map((name) => join(bin, name));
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
    join(home, path.root === "appData" ? "Library/Application Support" : "", path.path);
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
