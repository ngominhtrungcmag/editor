/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, readdir, readlink, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { withoutViewState } from "../edit";
import { findDocument, isProjectFile, DEFAULT_MANIFEST } from "../project-file";
import { projectInputs } from "../projects";

const SKIP = new Set(["node_modules", ".git", ".orbital", ".diffusion"]);
const cache = new Map<string, { key: string; hash: string }>();
/** The last bundle of each project: reused while neither the walk nor any file it read has changed. */
const bundles = new Map<string, { walked: string; inputs: { path: string; stamp: string }[] }>();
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

/**
 * A project record without what the app itself writes there when a project is opened, renamed or its export set up:
 * none of it changes a picture, and counting it would undo approvals. Null for any other file, or one that is not JSON.
 */
async function recordHash(name: string, path: string): Promise<string | null> {
  const isDocument = isProjectFile(name) && !name.includes(sep);
  if (!isDocument && name !== "package.json") return null;
  try {
    const { projectId: _id, displayName: _name, diffusion: _config, scripts: _scripts, ...record } = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    const kept = isDocument ? { version: record.version, entry: record.entry, assets: record.assets } : record;
    return createHash("sha256").update(JSON.stringify(kept)).digest("hex");
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) return null;
    throw error;
  }
}

/** A JSX file by what it draws: a click or a scroll in the editor writes view state into it. Null for any other file. */
async function codeHash(path: string): Promise<string | null> {
  if (!/\.[jt]sx$/i.test(path)) return null;
  const text = await readFile(path, "utf8");
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const raw = digest(text);
  const cached = code.get(path);
  if (cached?.raw === raw) return cached.hash;
  const hash = digest(await withoutViewState(path, text));
  if (code.size >= 20_000) code.delete(code.keys().next().value!);
  code.set(path, { raw, hash });
  return hash;
}
const code = new Map<string, { raw: string; hash: string }>();

/** The manifest the project uses, which its `.orbital` file may name. */
async function manifestFile(root: string): Promise<string> {
  // An unreadable project file is reported by the compile; the revision still has to be computable.
  const document = await findDocument(root).catch(() => null);
  return resolve(root, document?.data.assets ?? DEFAULT_MANIFEST);
}

async function manifestSources(root: string, manifest: string): Promise<string[]> {
  try {
    const text = await readFile(manifest, "utf8");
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
  if (cache.size >= 20_000) cache.delete(cache.keys().next().value!);
  cache.set(path, { key, hash });
  return hash;
}

const digestOf = (entries: Map<string, string[]>) => {
  const digest = createHash("sha256");
  for (const key of [...entries.keys()].sort()) digest.update(JSON.stringify([key, entries.get(key)])).update("\n");
  return digest.digest("hex");
};
const stampOf = (path: string) => fileStamp(path).then(({ key }) => key, () => "missing");

async function bundle(root: string, walked: string): Promise<{ inputs: string[]; failure: string | null }> {
  const last = bundles.get(root);
  if (last?.walked === walked && (await Promise.all(last.inputs.map(async input => await stampOf(input.path) === input.stamp))).every(Boolean)) {
    return { inputs: last.inputs.map(input => input.path), failure: null };
  }
  const result = await projectInputs(root);
  // A failed bundle names no inputs to watch, so it is tried again each time.
  if (result.failure !== null) bundles.delete(root);
  else bundles.set(root, { walked, inputs: await Promise.all(result.inputs.map(async path => ({ path, stamp: await stampOf(path) }))) });
  return result;
}

/**
 * The walk of the project, the manifest it uses with its assets, and every file its
 * bundle reads. node_modules is otherwise unseen; the lockfile is part of the revision.
 */
export async function sourceRevision(projectDir: string): Promise<{ hash: string; files: string[] }> {
  const root = await realpath(projectDir);
  const manifest = await manifestFile(root);
  const assets = await manifestSources(root, manifest);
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
        entries.set(name, ["file", await recordHash(name, path) ?? await codeHash(path) ?? await fileHash(path)]);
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
  const hashOf = async (path: string) => fileHash(path).catch(error => {
    if (notFound(error)) return "missing";
    throw error;
  });
  entries.set("manifest:", [relative(root, manifest), await stat(manifest).then(info => info.isFile(), () => false) ? await hashOf(manifest) : "missing"]);
  const { inputs, failure } = await bundle(root, digestOf(entries));
  for (const path of inputs) {
    const name = relative(root, path);
    // A project that imports its own package.json can draw any field of it.
    if (!entries.has(name) || name === "package.json") entries.set(`input:${name}`, ["input", await hashOf(path)]);
  }
  if (failure !== null) entries.set("bundle:", ["failed", failure]);
  return { hash: digestOf(entries), files: [...files].sort() };
}
