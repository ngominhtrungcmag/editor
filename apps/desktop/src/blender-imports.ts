import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

import { writeFileAtomic } from "./atomic";

type ImportRecord = { film: string; render: string; copy: string };

const manifestDir = (project: string) => join(project, ".orbital", "blender-imports");
const assetDir = (project: string) => join(project, "assets", "blender");

function filmKey(project: string, film: string): string {
  const path = relative(project, film);
  return isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`) ? resolve(film) : `./${path.split(sep).join("/")}`;
}

export function renderStamp(path: string): string | null {
  try {
    const file = statSync(path);
    return file.isFile() ? `${file.size}:${file.mtimeMs}` : null;
  } catch {
    return null;
  }
}

export function readBlenderImports(project: string): Map<string, { asset: string; render: string }[]> {
  const result = new Map<string, { asset: string; render: string }[]>();
  const manifests = manifestDir(project);
  let names: string[];
  try { names = readdirSync(manifests); } catch { return result; }
  for (const name of names) {
    if (!name.endsWith(".mov.json")) continue;
    try {
      const record = JSON.parse(readFileSync(join(manifests, name), "utf8")) as Partial<ImportRecord> | null;
      if (typeof record?.film !== "string" || typeof record.render !== "string") continue;
      const file = name.slice(0, -".json".length);
      const stamp = renderStamp(join(assetDir(project), file));
      if (!stamp || stamp !== record.copy) continue;
      const assets = result.get(record.film) ?? [];
      assets.push({ asset: `blender/${file}`, render: record.render });
      result.set(record.film, assets);
    } catch { /* A missing or invalid record does not establish ownership. */ }
  }
  return result;
}

export function rendersOf(project: string, film: string, render: string | null, imports = readBlenderImports(project)): { assets: string[]; current: string | null } {
  const records = imports.get(filmKey(project, film)) ?? [];
  return { assets: records.map(({ asset }) => asset), current: records.find((entry) => entry.render === render)?.asset ?? null };
}

export async function recordRenderImport(project: string, film: string, file: string, render: string): Promise<void> {
  if (file !== basename(file) || !file.endsWith(".mov")) throw new Error("Invalid Blender asset name.");
  const copy = renderStamp(join(assetDir(project), file));
  if (!copy) throw new Error("The imported Blender render could not be found.");
  const manifest = manifestDir(project);
  await mkdir(manifest, { recursive: true });
  const record: ImportRecord = { film: filmKey(project, film), render, copy };
  await writeFileAtomic(join(manifest, `${file}.json`), JSON.stringify(record));
}
