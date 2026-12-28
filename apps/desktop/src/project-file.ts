/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { basename, dirname, join, relative, resolve, sep } from "node:path";

export const PROJECT_FILE_EXTENSION = ".orbital";
export const PROJECT_FILE_VERSION = 1;

export type ProjectFileDescriptor = {
  version: 1;
  projectPath: string;
};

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
  return join(dirname(dir), `${basename(dir)}${PROJECT_FILE_EXTENSION}`);
}

export function parseProjectFile(text: string, filePath: string): ProjectFileDescriptor {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ProjectFileError(`Could not read project file "${basename(filePath)}": invalid JSON.`);
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ProjectFileError(`Could not read project file "${basename(filePath)}": expected a JSON object.`);
  }

  const descriptor = value as Record<string, unknown>;
  if (descriptor.version !== PROJECT_FILE_VERSION) {
    throw new ProjectFileError(
      `Could not open "${basename(filePath)}": unsupported project file version.`,
    );
  }
  if (typeof descriptor.projectPath !== "string" || !descriptor.projectPath.trim() || descriptor.projectPath.includes("\0")) {
    throw new ProjectFileError(`Could not open "${basename(filePath)}": projectPath is required.`);
  }

  return { version: PROJECT_FILE_VERSION, projectPath: descriptor.projectPath };
}

export function projectPathFromDescriptor(descriptor: ProjectFileDescriptor, filePath: string): string {
  return resolve(dirname(filePath), descriptor.projectPath);
}

export function projectFileContents(projectDir: string, filePath: string): string {
  const relativePath = relative(dirname(filePath), projectDir).split(sep).join("/") || ".";
  return JSON.stringify({ version: PROJECT_FILE_VERSION, projectPath: relativePath }, null, 2) + "\n";
}
