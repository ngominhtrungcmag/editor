/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash } from "node:crypto";
import { createReadStream, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parse } from "yaml";

const SKIP = new Set(["node_modules", ".git", ".orbital", ".diffusion"]);
const cache = new Map<string, { key: string; hash: string }>();

type Entry = { name: string; path: string; kind: "file" | "symlink" };

function plainCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isExportVideoOrAudio(name: string, root: string): boolean {
  const parts = relative(root, name).split("/");
  if (parts.length < 2 || parts[0] !== "exports") return false;
  return /\.(?:mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|ogg|flac)$/i.test(name);
}

function walk(root: string): Entry[] {
  const entries: Entry[] = [];
  const visited = new Set<string>();
  const visit = (directory: string) => {
    let real: string;
    try { real = realpathSync(directory); } catch { return; }
    if (visited.has(real)) return;
    visited.add(real);
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (SKIP.has(item.name)) continue;
      const path = join(directory, item.name);
      if (isExportVideoOrAudio(path, root)) continue;
      const name = relative(root, path);
      if (item.isSymbolicLink()) {
        let target: string;
        try { target = realpathSync(path); } catch { entries.push({ name: `symlink:${name}:broken`, path, kind: "symlink" }); continue; }
        let targetStat: ReturnType<typeof statSync>;
        try { targetStat = statSync(target); } catch { entries.push({ name: `symlink:${name}:broken`, path, kind: "symlink" }); continue; }
        if (targetStat.isDirectory()) {
          if (target.startsWith(`${resolve(root)}/`)) visit(target);
          else entries.push({ name: `symlink:${name}->${target}`, path: target, kind: "symlink" });
        } else {
          entries.push({ name: `symlink:${name}->${target}`, path: target, kind: "symlink" });
        }
      } else if (item.isDirectory()) visit(path);
      else entries.push({ name, path, kind: "file" });
    }
  };
  visit(root);
  return entries;
}

function manifestSources(projectDir: string): string[] {
  try {
    const value = parse(readFileSync(join(projectDir, "assets.yml"), "utf8")) as unknown;
    const sources: string[] = [];
    const visit = (item: unknown) => {
      if (Array.isArray(item)) { item.forEach(visit); return; }
      if (!item || typeof item !== "object") return;
      for (const [key, child] of Object.entries(item)) {
        if ((key === "source" || key === "path") && typeof child === "string") sources.push(child);
        else visit(child);
      }
    };
    visit(value);
    return sources;
  } catch {
    return [];
  }
}

async function fileHash(path: string): Promise<string> {
  const stat = statSync(path);
  const key = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  const cached = cache.get(path);
  if (cached?.key === key) return cached.hash;
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk as Buffer);
  const result = digest.digest("hex");
  cache.set(path, { key, hash: result });
  return result;
}

/** node_modules is intentionally unseen; package-lock.json remains part of the source revision. */
export async function sourceRevision(projectDir: string): Promise<{ hash: string; files: string[] }> {
  const root = resolve(projectDir);
  const entries = walk(root);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  for (const source of manifestSources(root)) {
    const path = resolve(root, source);
    try {
      const stat = statSync(path);
      if (stat.isFile() && !byName.has(source)) byName.set(source, { name: source, path, kind: "file" });
    } catch {
      byName.set(`missing:${source}`, { name: `missing:${source}`, path, kind: "file" });
    }
  }
  const sorted = [...byName.values()].sort((left, right) => plainCompare(left.name, right.name));
  const digest = createHash("sha256");
  const files: string[] = [];
  for (const entry of sorted) {
    digest.update(entry.name).update("\0");
    if (entry.name.startsWith("missing:")) digest.update("missing");
    else digest.update(Buffer.from(await fileHash(entry.path), "hex"));
    files.push(entry.name);
  }
  return { hash: digest.digest("hex"), files };
}
