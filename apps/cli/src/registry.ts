/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { P2_CATALOG_BLOCKS } from "./catalog-blocks";
import { CliInputError } from "./contract";

export const REGISTRY_SCHEMA_VERSION = 1 as const;

export type RegistryBlockCategory =
  | "lower-third"
  | "title-card"
  | "captions"
  | "transition"
  | "chart"
  | "overlay";

export type RegistryBlockFile = {
  relativePath: string;
  content: string;
};

export type RegistryBlockPreview = {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  sampleFrame: number;
};

export type RegistryBlockFixtureRender = {
  compositionId: string;
  representativeFrames: number[];
  width: number;
  height: number;
};

export type RegistryBlockMetadata = {
  id: string;
  name: string;
  category: RegistryBlockCategory;
  version: string;
  description: string;
  tags: string[];
  files: RegistryBlockFile[];
  defaultProps: Record<string, unknown>;
  preview?: RegistryBlockPreview;
  fixtureRender?: RegistryBlockFixtureRender;
};

export type RegistryBlockSummary = Omit<RegistryBlockMetadata, "files"> & {
  files: string[];
};

export type RegistryAddResult = {
  blockId: string;
  version: string;
  copiedFiles: string[];
  standalone: true;
};

export const BUILTIN_REGISTRY_BLOCKS: RegistryBlockMetadata[] = P2_CATALOG_BLOCKS;

/** Searches available standalone registry blocks by query and optional category, sorted deterministically by `id`. */
export function searchRegistry(
  query?: string,
  options?: { category?: string; blocks?: RegistryBlockMetadata[] },
): RegistryBlockSummary[] {
  const source = options?.blocks ?? BUILTIN_REGISTRY_BLOCKS;
  const normalizedCategory = options?.category?.trim().toLowerCase();
  const normalizedQuery = query?.trim().toLowerCase();

  return source
    .filter((block) => {
      if (normalizedCategory && block.category.toLowerCase() !== normalizedCategory) {
        return false;
      }
      if (!normalizedQuery) return true;
      return (
        block.id.toLowerCase().includes(normalizedQuery)
        || block.name.toLowerCase().includes(normalizedQuery)
        || block.description.toLowerCase().includes(normalizedQuery)
        || block.category.toLowerCase().includes(normalizedQuery)
        || block.tags.some((tag) => tag.toLowerCase().includes(normalizedQuery))
      );
    })
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ files, ...rest }) => ({
      ...rest,
      files: files.map((file) => file.relativePath),
    }));
}

/**
 * Copies a block's standalone source files into `<projectDir>/<targetDir ?? 'src/blocks'>/`.
 * Protects existing files unless `overwrite: true` is passed.
 */
export async function addRegistryBlock(
  blockId: string,
  projectDir: string,
  options?: { targetDir?: string; overwrite?: boolean; blocks?: RegistryBlockMetadata[] },
): Promise<RegistryAddResult> {
  const source = options?.blocks ?? BUILTIN_REGISTRY_BLOCKS;
  const block = source.find((candidate) => candidate.id === blockId);
  if (!block) {
    throw new CliInputError(
      `Unknown registry block "${blockId}".`,
      "REGISTRY_BLOCK_NOT_FOUND",
      "Run `orbital registry search --json` to list available block IDs.",
    );
  }

  const absProjectDir = resolve(projectDir);
  const targetBase = resolve(absProjectDir, options?.targetDir ?? join("src", "blocks"));

  const destinations = block.files.map((file) => {
    const dest = resolve(targetBase, file.relativePath);
    const relFromProject = relative(absProjectDir, dest);
    if (relFromProject.startsWith("..") || relFromProject === "") {
      throw new CliInputError(
        `Invalid target path "${dest}" outside project directory "${absProjectDir}".`,
        "INVALID_TARGET_PATH",
        "Pass a relative --target path inside the project directory.",
      );
    }
    return { dest, content: file.content };
  });

  if (!options?.overwrite) {
    for (const { dest } of destinations) {
      if (existsSync(dest)) {
        throw new CliInputError(
          `File already exists: ${dest}`,
          "REGISTRY_FILE_EXISTS",
          "Re-run with --overwrite to replace existing files, or choose a different --target directory.",
        );
      }
    }
  }

  const copiedFiles: string[] = [];
  for (const { dest, content } of destinations) {
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, content, "utf8");
    copiedFiles.push(dest);
  }

  return {
    blockId: block.id,
    version: block.version,
    copiedFiles,
    standalone: true,
  };
}
