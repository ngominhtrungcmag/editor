/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { CliInputError } from "./contract";

const BatchJob = z
  .strictObject({
    id: z.string().trim().min(1, "scene id is required"),
    output: z.string().trim().min(1, "output path is required"),
    propsFile: z.string().trim().min(1).optional(),
    props: z.unknown().optional(),
    preset: z.enum(["preview", "draft", "final"]).optional(),
    startFrame: z.number().int().min(0).optional(),
    endFrame: z.number().int().min(1).optional(),
    noAudio: z.boolean().optional(),
  })
  .superRefine((job, ctx) => {
    if (job.propsFile !== undefined && job.props !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "use either propsFile or props, not both",
        path: ["propsFile"],
      });
    }
    if (
      job.startFrame !== undefined &&
      job.endFrame !== undefined &&
      job.endFrame <= job.startFrame
    ) {
      ctx.addIssue({
        code: "custom",
        message: "endFrame must be greater than startFrame",
        path: ["endFrame"],
      });
    }
  });

const BatchManifest = z.strictObject({
  project: z.string().trim().min(1, "project path is required"),
  jobs: z.array(BatchJob).min(1, "at least one batch job is required"),
});

export type BatchJob = z.infer<typeof BatchJob> & {
  output: string;
  propsFile?: string;
};

export type BatchManifest = {
  project: string;
  jobs: BatchJob[];
};

function readJson(file: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    throw new CliInputError(
      `Failed to read batch manifest ${file}: ${error instanceof Error ? error.message : String(error)}`,
      "BATCH_MANIFEST_READ_ERROR",
      "Ensure the batch manifest is readable.",
    );
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new CliInputError(
      `Invalid JSON in batch manifest ${file}: ${error instanceof Error ? error.message : String(error)}`,
      "INVALID_BATCH_MANIFEST_JSON",
      "Fix the manifest JSON and retry.",
    );
  }
}

function existingDirectory(path: string, field: string): void {
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    throw new CliInputError(
      `${field} directory not found: ${path}`,
      "BATCH_PROJECT_NOT_FOUND",
      "Pass a batch manifest with a project path to an existing directory.",
    );
  }
}

/** Loads and resolves a batch manifest relative to the manifest file. */
export function loadBatchManifest(
  filePath: string,
  cwd = process.cwd(),
): { file: string; manifest: BatchManifest } {
  const file = resolve(cwd, filePath);
  if (!existsSync(file)) {
    throw new CliInputError(
      `Batch manifest not found: ${file}`,
      "BATCH_MANIFEST_NOT_FOUND",
      "Pass a path to an existing JSON batch manifest.",
    );
  }
  const parsed = BatchManifest.safeParse(readJson(file));
  if (!parsed.success) {
    throw new CliInputError(
      z.prettifyError(parsed.error),
      "INVALID_BATCH_MANIFEST",
      "Use { project, jobs: [{ id, output, propsFile? | props? }] } in the manifest.",
    );
  }

  const base = dirname(file);
  const project = resolve(base, parsed.data.project);
  existingDirectory(project, "Project");
  const jobs = parsed.data.jobs.map((job) => ({
    ...job,
    output: resolve(base, job.output),
    ...(job.propsFile === undefined
      ? {}
      : { propsFile: resolve(base, job.propsFile) }),
  }));
  return { file, manifest: { project, jobs } };
}

/** Reads a job's optional props file after manifest paths have been resolved. */
export function readBatchProps(filePath: string): unknown {
  if (!existsSync(filePath)) {
    throw new CliInputError(
      `Batch props file not found: ${filePath}`,
      "BATCH_PROPS_FILE_NOT_FOUND",
      "Pass a propsFile path to an existing JSON file.",
    );
  }
  return readJson(filePath);
}

/** Creates a missing output directory before the renderer opens its file target. */
export function ensureBatchOutputDirectory(filePath: string): void {
  try {
    mkdirSync(dirname(filePath), { recursive: true });
  } catch (error) {
    throw new CliInputError(
      `Could not create batch output directory for ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      "BATCH_OUTPUT_DIRECTORY_ERROR",
      "Choose an output path in a writable directory and retry.",
    );
  }
}

/** Collects reproducibility metadata for a completed batch output. Missing files are tolerated for mocked/remote renderers. */
export function inspectBatchOutput(
  filePath: string,
  startedAt: number,
): {
  bytes?: number;
  sha256?: string;
  durationMs: number;
} {
  const durationMs = Math.max(0, Date.now() - startedAt);
  try {
    const info = statSync(filePath);
    if (!info.isFile()) return { durationMs };
    const hash = createHash("sha256")
      .update(readFileSync(filePath))
      .digest("hex");
    return { bytes: info.size, sha256: hash, durationMs };
  } catch {
    return { durationMs };
  }
}
