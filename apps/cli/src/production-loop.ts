/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const PRODUCTION_LOOP_STAGES = [
  "context",
  "plan",
  "edit",
  "check",
  "capture",
  "inspect",
  "render",
] as const;

export type ProductionStage = (typeof PRODUCTION_LOOP_STAGES)[number];

export type ProjectContextSnapshot = {
  version: 1;
  projectDir: string;
  entryFile: string | null;
  source: string | null;
  composition: unknown | null;
  assets: string | null;
  frameMd: string | null;
  revision: number;
};

export type RenderLoopOutput = {
  kind: "capture" | "render" | "manifest";
  path: string;
  frameHash?: string;
};

export type RenderLoopSummary = {
  version: 1;
  status: "succeeded" | "failed" | "incomplete";
  completedStages: ProductionStage[];
  changedFiles: string[];
  outputs: RenderLoopOutput[];
  warnings: string[];
  unresolvedErrors: string[];
  revision: number;
};

export type ProductionLoopHooks = {
  plan: (context: ProjectContextSnapshot) => Promise<void> | void;
  edit: (
    context: ProjectContextSnapshot,
  ) =>
    | Promise<{ changedFiles: string[]; warnings?: string[]; revision?: number } | void>
    | { changedFiles: string[]; warnings?: string[]; revision?: number }
    | void;
  check: (
    context: ProjectContextSnapshot,
  ) =>
    | Promise<{ ok: boolean; warnings?: string[]; errors?: string[] }>
    | { ok: boolean; warnings?: string[]; errors?: string[] };
  capture: (
    context: ProjectContextSnapshot,
  ) =>
    | Promise<{ outputs: RenderLoopOutput[]; warnings?: string[]; errors?: string[] }>
    | { outputs: RenderLoopOutput[]; warnings?: string[]; errors?: string[] };
  inspect: (
    context: ProjectContextSnapshot,
    outputs: RenderLoopOutput[],
  ) =>
    | Promise<{ ok: boolean; warnings?: string[]; errors?: string[] }>
    | { ok: boolean; warnings?: string[]; errors?: string[] };
  render?: (
    context: ProjectContextSnapshot,
  ) =>
    | Promise<{ outputs: RenderLoopOutput[]; warnings?: string[]; errors?: string[] }>
    | { outputs: RenderLoopOutput[]; warnings?: string[]; errors?: string[] };
};

const ENTRY_CANDIDATES = ["index.tsx", "index.ts", "index.jsx", "index.js"] as const;
const FRAME_MD_CANDIDATES = ["FRAME.md", join("docs", "brand", "FRAME.md")] as const;
const HISTORY_CANDIDATES = [join(".orbital", "history.json"), join(".diffusion", "history.json")] as const;

function readTextIfExists(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  return readFileSync(filePath, "utf8");
}

function readJsonIfExists(filePath: string): unknown | null {
  const raw = readTextIfExists(filePath);
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function detectRevision(absDir: string): number {
  for (const rel of HISTORY_CANDIDATES) {
    const parsed = readJsonIfExists(join(absDir, rel));
    if (Array.isArray(parsed)) return parsed.length;
    if (
      typeof parsed === "object"
      && parsed !== null
      && Array.isArray((parsed as { entries?: unknown }).entries)
    ) {
      return (parsed as { entries: unknown[] }).entries.length;
    }
  }
  return 0;
}

function detectComposition(absDir: string): unknown | null {
  const direct = readJsonIfExists(join(absDir, "composition.json"));
  if (direct !== null) return direct;

  const pkg = readJsonIfExists(join(absDir, "package.json"));
  if (typeof pkg === "object" && pkg !== null) {
    const record = pkg as Record<string, unknown>;
    if ("orbital" in record && record.orbital !== undefined) return record.orbital;
    if ("diffusion" in record && record.diffusion !== undefined) return record.diffusion;
  }
  return null;
}

/**
 * Collects the canonical project context snapshot before planning or editing:
 * entry source, `assets.yml`, `FRAME.md` (or `docs/brand/FRAME.md`),
 * composition metadata, and project revision.
 */
export async function collectProjectContext(
  projectDir: string,
  options?: { revision?: number; composition?: unknown },
): Promise<ProjectContextSnapshot> {
  const absDir = resolve(projectDir);

  let entryFile: string | null = null;
  let source: string | null = null;
  for (const candidate of ENTRY_CANDIDATES) {
    const content = readTextIfExists(join(absDir, candidate));
    if (content !== null) {
      entryFile = candidate;
      source = content;
      break;
    }
  }

  const assets = readTextIfExists(join(absDir, "assets.yml"));

  let frameMd: string | null = null;
  for (const candidate of FRAME_MD_CANDIDATES) {
    const content = readTextIfExists(join(absDir, candidate));
    if (content !== null) {
      frameMd = content;
      break;
    }
  }

  const composition =
    options !== undefined && "composition" in options
      ? (options.composition ?? null)
      : detectComposition(absDir);

  const revision = options?.revision ?? detectRevision(absDir);

  return {
    version: 1,
    projectDir: absDir,
    entryFile,
    source,
    composition,
    assets,
    frameMd,
    revision,
  };
}

/**
 * Evaluates whether the agent production loop satisfied all required
 * verification stages (`check`, `capture`, `inspect`, and `render` unless
 * `requireRender: false`) with verified outputs and no unresolved errors.
 * Compile/`check` pass alone is never treated as `succeeded`.
 */
export function evaluateLoopCompletion(input: {
  completedStages: ProductionStage[];
  changedFiles: string[];
  outputs: RenderLoopOutput[];
  warnings?: string[];
  unresolvedErrors?: string[];
  revision: number;
  requireRender?: boolean;
}): RenderLoopSummary {
  const completedStages: ProductionStage[] = [];
  for (const stage of input.completedStages) {
    if (!completedStages.includes(stage)) {
      completedStages.push(stage);
    }
  }

  const warnings = [...(input.warnings ?? [])];
  const initialErrors = [...(input.unresolvedErrors ?? [])];
  const unresolvedErrors = [...initialErrors];

  const requiredStages: ProductionStage[] =
    input.requireRender === false
      ? ["check", "capture", "inspect"]
      : ["check", "capture", "inspect", "render"];

  let missingVerification = false;
  for (const stage of requiredStages) {
    if (!completedStages.includes(stage)) {
      missingVerification = true;
      unresolvedErrors.push(
        `Missing required verification stage "${stage}": compile/check pass alone cannot mark the loop succeeded.`,
      );
    }
  }

  if (input.outputs.length === 0) {
    missingVerification = true;
    unresolvedErrors.push(
      "Missing render/capture outputs: at least one verified output artifact is required.",
    );
  }

  const status: RenderLoopSummary["status"] =
    initialErrors.length > 0
      ? "failed"
      : missingVerification
        ? "incomplete"
        : "succeeded";

  return {
    version: 1,
    status,
    completedStages,
    changedFiles: [...input.changedFiles],
    outputs: [...input.outputs],
    warnings,
    unresolvedErrors,
    revision: input.revision,
  };
}

/**
 * Executes the strict agent production loop:
 * `context -> plan -> edit -> check -> capture -> inspect -> render`,
 * returning the collected context snapshot and evaluated `RenderLoopSummary`.
 */
export async function runAgentProductionLoop(
  projectDir: string,
  hooks: ProductionLoopHooks,
  options?: { revision?: number; requireRender?: boolean },
): Promise<{ context: ProjectContextSnapshot; summary: RenderLoopSummary }> {
  const completedStages: ProductionStage[] = [];
  const changedFiles: string[] = [];
  const outputs: RenderLoopOutput[] = [];
  const warnings: string[] = [];
  const unresolvedErrors: string[] = [];

  const context = await collectProjectContext(projectDir, {
    revision: options?.revision,
  });
  let revision = context.revision;
  completedStages.push("context");

  const finalize = () => ({
    context,
    summary: evaluateLoopCompletion({
      completedStages,
      changedFiles,
      outputs,
      warnings,
      unresolvedErrors,
      revision,
      requireRender: options?.requireRender,
    }),
  });

  try {
    await hooks.plan(context);
    completedStages.push("plan");

    const editResult = await hooks.edit(context);
    if (editResult) {
      changedFiles.push(...editResult.changedFiles);
      if (editResult.warnings) warnings.push(...editResult.warnings);
      if (editResult.revision !== undefined) revision = editResult.revision;
    }
    completedStages.push("edit");

    const checkResult = await hooks.check(context);
    if (checkResult.warnings) warnings.push(...checkResult.warnings);
    if (!checkResult.ok || (checkResult.errors && checkResult.errors.length > 0)) {
      unresolvedErrors.push(
        ...(checkResult.errors && checkResult.errors.length > 0
          ? checkResult.errors
          : ["Preflight check failed."]),
      );
      return finalize();
    }
    completedStages.push("check");

    const captureResult = await hooks.capture(context);
    outputs.push(...captureResult.outputs);
    if (captureResult.warnings) warnings.push(...captureResult.warnings);
    if (captureResult.errors && captureResult.errors.length > 0) {
      unresolvedErrors.push(...captureResult.errors);
      return finalize();
    }
    completedStages.push("capture");

    const inspectResult = await hooks.inspect(context, outputs);
    if (inspectResult.warnings) warnings.push(...inspectResult.warnings);
    if (!inspectResult.ok || (inspectResult.errors && inspectResult.errors.length > 0)) {
      unresolvedErrors.push(
        ...(inspectResult.errors && inspectResult.errors.length > 0
          ? inspectResult.errors
          : ["Visual inspection failed."]),
      );
      return finalize();
    }
    completedStages.push("inspect");

    if (hooks.render) {
      const renderResult = await hooks.render(context);
      outputs.push(...renderResult.outputs);
      if (renderResult.warnings) warnings.push(...renderResult.warnings);
      if (renderResult.errors && renderResult.errors.length > 0) {
        unresolvedErrors.push(...renderResult.errors);
        return finalize();
      }
      completedStages.push("render");
    }

    return finalize();
  } catch (err) {
    unresolvedErrors.push(err instanceof Error ? err.message : String(err));
    return finalize();
  }
}
