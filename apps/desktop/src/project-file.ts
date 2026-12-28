/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const PROJECT_FILE_EXTENSION = ".orbital";
export const PROJECT_FILE_VERSION = 2;
export const DEFAULT_MANIFEST = "assets.yml";
const MAX_BYTES = 8 * 1024 * 1024;

export type ProjectDocument = {
  version: 2;
  id: string;
  name: string;
  entry: string;
  assets: string;
  settings: Record<string, unknown>;
};
type ProjectFileDescriptor = ProjectDocument | { version: 1; projectPath: string };
export type StoredDocument = { path: string; data: ProjectDocument };

export class ProjectFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectFileError";
  }
}

export function isProjectFile(path: string): boolean {
  return typeof path === "string" && path.toLowerCase().endsWith(PROJECT_FILE_EXTENSION);
}

export function projectFileFromArgv(argv: string[], cwd = process.cwd()): string | null {
  const file = argv.slice(1).find((arg) =>
    !arg.startsWith("-") && !/^[a-z][\w+.-]*:\/\//i.test(arg) && isProjectFile(arg),
  );
  return file ? resolve(cwd, file) : null;
}

export function descriptorPathForProject(projectDir: string): string {
  const dir = resolve(projectDir);
  return join(dir, `${basename(dir)}${PROJECT_FILE_EXTENSION}`);
}

function validString(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !value.includes("\0");
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function parseProjectFile(text: string, filePath: string): ProjectFileDescriptor {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ProjectFileError(`Could not read project file "${basename(filePath)}": invalid JSON.`);
  }

  if (!record(value)) {
    throw new ProjectFileError(`Could not read project file "${basename(filePath)}": expected a JSON object.`);
  }

  if (value.version === 1) {
    if (!validString(value.projectPath)) throw new ProjectFileError(`"${basename(filePath)}": projectPath is required.`);
    return { version: 1, projectPath: value.projectPath };
  }
  if (value.version !== PROJECT_FILE_VERSION) {
    throw new ProjectFileError(
      `Could not open "${basename(filePath)}": unsupported project file version.`,
    );
  }
  const { id, name, entry, assets = DEFAULT_MANIFEST, settings = {} } = value;
  if (!validString(id) || !validString(name) || !record(settings)) {
    throw new ProjectFileError(`"${basename(filePath)}": invalid project id, name or settings.`);
  }
  // A manifest is a single YAML file at the project root. Source can live in subfolders.
  if (!validString(entry) || /[:\\]/.test(entry) || entry.startsWith("/") || entry.split("/").includes("..") || !/\.[jt]sx?$/.test(entry)) {
    throw new ProjectFileError(`"${basename(filePath)}": expected a relative JSX, TS or JS entry inside the project.`);
  }
  if (!validString(assets) || !/^[^/\\:]+\.ya?ml$/i.test(assets)) {
    throw new ProjectFileError(`"${basename(filePath)}": invalid asset manifest filename.`);
  }
  return { ...value, version: PROJECT_FILE_VERSION, id, name, entry, assets, settings };
}

export function projectPathFromDescriptor(descriptor: ProjectFileDescriptor, filePath: string): string {
  return descriptor.version === 1 ? resolve(dirname(filePath), descriptor.projectPath) : dirname(filePath);
}

export function projectFileContents(data: ProjectDocument, path: string): string {
  const text = JSON.stringify(data, null, 2) + "\n";
  if (Buffer.byteLength(text) > MAX_BYTES) throw new ProjectFileError("Project settings exceed 8 MiB.");
  parseProjectFile(text, path);
  return text;
}

export async function readProjectFile(path: string): Promise<ProjectFileDescriptor> {
  let text: string;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > MAX_BYTES) throw new Error("Invalid document");
    text = await readFile(path, "utf8");
  } catch {
    throw new ProjectFileError(`Could not open "${basename(path)}": project file could not be read.`);
  }
  return parseProjectFile(text, path);
}

/** Folder-based APIs and recent records must resolve the same document as a direct open. */
export async function findDocument(dir: string): Promise<StoredDocument | null> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  });
  let found: StoredDocument | null = null;
  for (const item of entries) {
    if (item.isDirectory() || !isProjectFile(item.name)) continue;
    const path = join(dir, item.name);
    const data = await readProjectFile(path);
    if (data.version === 1) continue;
    if (found) throw new ProjectFileError(`Multiple Orbital projects in "${basename(dir)}". Keep one project per folder.`);
    found = { path, data };
  }
  return found;
}

export async function validateEntry(dir: string, entry: string): Promise<void> {
  const file = join(dir, entry);
  if (!(await stat(file).catch(() => null))?.isFile()) throw new ProjectFileError(`Project entry not found: ${entry}`);
  const path = relative(await realpath(dir), await realpath(file));
  if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    throw new ProjectFileError(`Project entry is outside the project folder: ${entry}`);
  }
}
