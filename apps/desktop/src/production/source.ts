/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, readdir, readlink, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const SKIP = new Set(["node_modules", ".git", ".orbital", ".diffusion"]);
const cache = new Map<string, { key: string; hash: string }>();
const notFound = (error: unknown) => ["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "");

export function insideProject(root: string, path: string): boolean {
  const name = relative(root, path);
  return name !== ".." && !name.startsWith(`..${sep}`) && !isAbsolute(name);
}

export function assetPath(root: string, source: string): string | null {
  if (/^file:/i.test(source)) return fileURLToPath(source);
  if (/^[a-z][a-z0-9+.-]*:/i.test(source) && !isAbsolute(source)) return null;
  return resolve(root, source);
}

async function manifestSources(root: string): Promise<string[]> {
  try {
    const text = await readFile(resolve(root, "assets.yml"), "utf8");
    const parsed = parse(text) as { assets?: { source?: string }[] } | null;
    return (Array.isArray(parsed?.assets) ? parsed.assets : []).flatMap(item => {
      if (typeof item?.source !== "string") return [];
      const path = assetPath(root, item.source);
      return path ? [path] : [];
    });
  } catch (error) {
    if (notFound(error) || error instanceof SyntaxError || (error as Error).name === "YAMLParseError") return [];
    throw error;
  }
}

async function fileStamp(path: string) {
  const info = await stat(path, { bigint: true });
  return { regular: info.isFile(), key: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":") };
}

export async function fileHash(path: string, force = false): Promise<string> {
  const { key, regular } = await fileStamp(path);
  if (!regular) throw new Error("Expected a regular project file");
  const cached = cache.get(path);
  if (!force && cached?.key === key) return cached.hash;
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk as Buffer);
  if ((await fileStamp(path)).key !== key) throw new Error("A file changed while hashing the project");
  const hash = digest.digest("hex");
  if (cache.size >= 4096) cache.delete(cache.keys().next().value!);
  cache.set(path, { key, hash });
  return hash;
}

/** Edits inside node_modules go unseen; the lockfile is part of the revision. */
export async function sourceRevision(projectDir: string): Promise<{ hash: string; files: string[] }> {
  const root = await realpath(projectDir);
  const assets = await manifestSources(root);
  const assetSet = new Set(assets);
  const entries = new Map<string, string[]>();
  const files = new Set<string>();
  async function walk(directory: string, ancestors: ReadonlySet<string>) {
    const next = new Set([...ancestors, directory]);
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (SKIP.has(item.name)) continue;
      const path = resolve(directory, item.name);
      const name = relative(root, path);
      const parts = name.split(sep);
      if (!assetSet.has(path) && parts.length > 1 && parts[0] === "exports" && /\.(?:mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|ogg|flac)$/i.test(name)) continue;
      if (item.isDirectory()) await walk(path, next);
      else if (item.isFile()) {
        entries.set(name, ["file", await fileHash(path)]);
        files.add(name);
      } else if (item.isSymbolicLink()) {
        const link = await readlink(path);
        try {
          const target = await realpath(path);
          const info = await stat(target);
          if (info.isFile()) entries.set(name, ["link-file", link, await fileHash(target)]);
          else if (info.isDirectory()) {
            entries.set(name, ["link-directory", link, target]);
            if (insideProject(root, target) && !next.has(target) && !relative(root, target).split(sep).some(part => SKIP.has(part))) await walk(target, next);
          } else entries.set(name, ["link-special", link]);
        } catch (error) {
          if (!notFound(error)) throw error;
          entries.set(name, ["broken-link", link]);
        }
      }
    }
  }
  await walk(root, new Set());
  for (const path of assets) {
    const internal = insideProject(root, path);
    const name = internal ? relative(root, path) : path;
    if (internal && entries.has(name)) continue;
    try {
      const info = await stat(path);
      if (info.isFile()) {
        entries.set(internal ? name : `asset:${name}`, ["asset", await fileHash(path)]);
        if (internal && await realpath(path) === path) files.add(name);
      } else entries.set(`asset:${name}`, ["not-a-file"]);
    } catch (error) {
      if (!notFound(error)) throw error;
      entries.set(`asset:${name}`, ["missing"]);
    }
  }
  const digest = createHash("sha256");
  for (const key of [...entries.keys()].sort()) digest.update(JSON.stringify([key, entries.get(key)])).update("\n");
  return { hash: digest.digest("hex"), files: [...files].sort() };
}
