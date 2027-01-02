/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { CliInputError } from "./contract";

export const REGISTRY_SCHEMA_VERSION = 1 as const;

export type RegistryBlockCategory = "title-card" | "chart" | "overlay" | "logo-sting" | "drawing";

export type RegistryBlockFile = {
  relativePath: string;
  content: string;
};

/** Metadata lives in the CLI. Source contents are loaded from docs/blocks. */
export type RegistryBlockMetadata = {
  id: string;
  name: string;
  category: RegistryBlockCategory;
  version: string;
  description: string;
  tags: string[];
  files: string[];
  defaultProps: Record<string, unknown>;
};

export type RegistryBlock = RegistryBlockMetadata & {
  sourceFiles: RegistryBlockFile[];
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

export const BUILTIN_REGISTRY_BLOCKS: RegistryBlockMetadata[] = [
  {
    id: "kinetic-title",
    name: "Kinetic Title",
    category: "title-card",
    version: "1.0.0",
    description: "Staggered title words in a restrained lockup.",
    tags: ["title", "kinetic-type", "typography", "motion"],
    files: ["kinetic-title.tsx", "kinetic-title.demo.tsx", "motion-math.ts"],
    defaultProps: {
      width: 1920,
      height: 1080,
      start: 0,
      end: 5,
      words: ["Make", "the", "frame", "move"],
      color: "#F8F8F8",
    },
  },
  {
    id: "count-up",
    name: "Count Up",
    category: "overlay",
    version: "1.0.0",
    description: "A clock-driven number animation that lands on an exact value.",
    tags: ["number", "counter", "data", "mono"],
    files: ["count-up.tsx", "count-up.demo.tsx", "motion-math.ts"],
    defaultProps: {
      width: 1920,
      height: 1080,
      start: 0,
      end: 4,
      from: 0,
      to: 428,
      suffix: " units",
      decimals: 0,
      color: "#F8F8F8",
    },
  },
  {
    id: "bar-chart",
    name: "Bar Chart",
    category: "chart",
    version: "1.0.0",
    description: "Clock-driven proportional bars with readable data labels.",
    tags: ["chart", "bar", "data", "analytics"],
    files: ["bar-chart.tsx", "bar-chart.demo.tsx", "motion-math.ts"],
    defaultProps: {
      width: 1920,
      height: 1080,
      start: 0,
      end: 5,
      bars: [
        { label: "Q1", value: 42 },
        { label: "Q2", value: 68 },
        { label: "Q3", value: 84 },
        { label: "Q4", value: 96 },
      ],
      maxValue: 100,
      color: "#F8F8F8",
      labelColor: "#A4A4A4",
    },
  },
  {
    id: "logo-sting",
    name: "Logo Sting",
    category: "logo-sting",
    version: "1.0.0",
    description: "A supplied image and wordmark lockup with a short reveal.",
    tags: ["logo", "brand", "sting", "lockup"],
    files: ["logo-sting.tsx", "logo-sting.demo.tsx", "motion-math.ts", "assets/logo-sting-mark.svg"],
    defaultProps: {
      width: 1920,
      height: 1080,
      start: 0,
      end: 4,
      src: "logo-sting-mark.svg",
      wordmark: "WORDMARK",
      textColor: "#F8F8F8",
    },
  },
  {
    id: "vector-art",
    name: "Vector Art",
    category: "drawing",
    version: "1.0.0",
    description: "Vector shapes, custom paths, gradients and stroke reveals.",
    tags: ["vector", "shape", "path", "gradient", "fill", "stroke", "draw"],
    files: ["vector-art.tsx", "vector-art.demo.tsx"],
    defaultProps: {
      shape: "check",
      width: 176,
      height: 134,
      start: 0,
      end: 3,
      stroke: "#FFE0A3",
      strokeWidth: 18,
      draw: 0.8,
    },
  },
];

type RegistryOptions = {
  blocks?: RegistryBlockMetadata[];
  docsDir?: string;
};

/** Finds the source tree in a checkout and in Contents/Resources/docs. */
export function resolveRegistryBlocksDir(explicitDir?: string): string {
  const moduleDir = typeof __dirname === "string" ? __dirname : undefined;
  const candidates = explicitDir
    ? [explicitDir]
    : [
        process.env.DIFFUSION_APP_PATH
          ? join(process.env.DIFFUSION_APP_PATH, "Contents", "Resources", "docs", "blocks")
          : undefined,
        moduleDir ? resolve(moduleDir, "../../../docs/blocks") : undefined,
        moduleDir ? resolve(moduleDir, "../docs/blocks") : undefined,
      ];

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate) && statSync(candidate).isDirectory()) {
      return resolve(candidate);
    }
  }

  const expected = explicitDir ?? "docs/blocks in the repository or packaged docs resource";
  throw new CliInputError(
    `Orbital registry sources are missing. Expected ${expected}.`,
    "REGISTRY_DOCS_NOT_FOUND",
    "Restore the packaged docs/blocks directory or run the CLI from an Orbital checkout.",
  );
}

function readBlockFiles(block: RegistryBlockMetadata, docsDir: string): RegistryBlockFile[] {
  return block.files.map((relativePath) => {
    const sourcePath = resolve(docsDir, relativePath);
    const relativeSource = relative(docsDir, sourcePath);
    if (relativeSource.startsWith("..") || relativeSource === "") {
      throw new CliInputError(
        `Invalid registry source path "${relativePath}" for block "${block.id}".`,
        "REGISTRY_SOURCE_PATH_INVALID",
        "Registry metadata must name files inside docs/blocks.",
      );
    }
    if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
      throw new CliInputError(
        `Registry source is missing for "${block.id}": ${relativePath}`,
        "REGISTRY_SOURCE_NOT_FOUND",
        "Restore the block source under docs/blocks and retry.",
      );
    }
    return { relativePath, content: readFileSync(sourcePath, "utf8") };
  });
}

export function loadRegistryBlocks(options: RegistryOptions = {}): RegistryBlock[] {
  const docsDir = resolveRegistryBlocksDir(options.docsDir);
  const metadata = options.blocks ?? BUILTIN_REGISTRY_BLOCKS;
  return metadata.map((block) => ({
    ...block,
    sourceFiles: readBlockFiles(block, docsDir),
  }));
}

/** Searches source-backed registry blocks by query and optional category. */
export function searchRegistry(
  query?: string,
  options?: { category?: string; blocks?: RegistryBlockMetadata[]; docsDir?: string },
): RegistryBlockSummary[] {
  const normalizedCategory = options?.category?.trim().toLowerCase();
  const normalizedQuery = query?.trim().toLowerCase();
  const source = loadRegistryBlocks(options);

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
    .map(({ sourceFiles: _sourceFiles, ...block }) => block);
}

/** Copies a source-backed block into `<projectDir>/<targetDir ?? 'src/blocks'>/`. */
export async function addRegistryBlock(
  blockId: string,
  projectDir: string,
  options?: { targetDir?: string; overwrite?: boolean; blocks?: RegistryBlockMetadata[]; docsDir?: string },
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

  const docsDir = resolveRegistryBlocksDir(options?.docsDir);
  const sourceFiles = readBlockFiles(block, docsDir);
  const absProjectDir = resolve(projectDir);
  const targetBase = resolve(absProjectDir, options?.targetDir ?? join("src", "blocks"));
  const destinations = sourceFiles.map((file) => {
    const root = file.relativePath.startsWith("assets/") ? absProjectDir : targetBase;
    const dest = resolve(root, file.relativePath);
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
    for (const { dest, content } of destinations) {
      if (existsSync(dest)) {
        if (readFileSync(dest, "utf8") === content) continue;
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
    if (!options?.overwrite && existsSync(dest) && readFileSync(dest, "utf8") === content) {
      continue;
    }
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
