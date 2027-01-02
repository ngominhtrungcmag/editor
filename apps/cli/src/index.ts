#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { Argument, Command } from "commander";
import { z } from "zod";
import { version } from "../../../package.json";
import { byokDefaultModel, toolByName } from "@orbital/dapi";
import { APP_NAME, call, configuredMcpUrl, isAppDown } from "./cli-client";
import {
  CLI_EXIT_CODES,
  classifyCliError,
  createErrorEnvelope,
  createSuccessEnvelope,
  type CliEnvelope,
} from "./contract";
import {
  DEFAULT_FRAME_TOKENS,
  validateDesignTokens,
  type FrameDesignTokens,
} from "./design-tokens";
import {
  ensureBatchOutputDirectory,
  inspectBatchOutput,
  loadBatchManifest,
  readBatchProps,
  type BatchJob,
} from "./batch";
import { runProxy } from "./mcp-proxy";
import { isByokCall, rejectCloudOnly } from "./byok-client";
import {
  PRODUCTION_LOOP_STAGES,
  collectProjectContext,
  runAgentProductionLoop,
} from "./production-loop";
import {
  REGISTRY_SCHEMA_VERSION,
  addRegistryBlock,
  searchRegistry,
} from "./registry";
import { createOrbitalService, serializePlainJson, stripAnsi } from "./service";
import {
  buildBlenderMotionArgs,
  importBlenderRender,
  requireAbsoluteDirectory,
  resolveBlenderMotionSkillDir,
  runBlenderMotionCommand,
} from "./blender-motion";
import { convertBobScene, previewBobScene } from "./bob";
import { runBlenderMcp } from "./blender-mcp";

import type { GenericTool, ToolInput, ToolName } from "@orbital/dapi";

export type CliDeps = {
  call?: typeof call;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  setExitCode?: (code: number) => void;
  signal?: AbortSignal;
};

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function appError(e: unknown): never {
  if (isAppDown(e))
    fail(`${APP_NAME} is not running. Launch the app first, then retry.`);
  fail((e as Error).message);
}

/** The tool's description, verbatim. */
function describe(name: ToolName): string {
  return toolByName(name).description;
}

/** An input field's description, verbatim, for the option that maps onto it. */
function field(name: ToolName, key: string): string {
  const tool: GenericTool = toolByName(name);
  const schema = tool.input.shape[key];
  if (schema === undefined)
    throw new Error(`tool ${name} has no input field "${key}"`);
  return schema.description ?? "";
}

/**
 * Checks the input against the tool's schema, calls the tool, and prints
 * what the app returns — its structured content, as one JSON object, the
 * same thing an agent receives. Strings stay strings: times like "45f" are
 * parsed by the schema on both sides.
 */
async function run<N extends ToolName>(
  name: N,
  input: ToolInput<N>,
): Promise<void> {
  const parsed = toolByName(name).input.safeParse(input);
  if (!parsed.success) fail(z.prettifyError(parsed.error));
  const output = await call(name, input).catch(appError);
  console.log(JSON.stringify(output));
}

// Numbers are converted so the schema can check them as numbers; an empty or
// non-numeric string becomes NaN, which the schema rejects with its own message.
const numeric = (value: string): number =>
  value.trim() === "" ? NaN : Number(value);

/**
 * A local file (or frames folder) that exists is sent as its absolute path;
 * anything else — a URL, or a library path (`b-roll/clip.mp4`) — is passed
 * through for the app to resolve. Library paths need an open project.
 */
function assetPath(ref: string): string {
  const abs = resolve(ref);
  if (existsSync(abs)) return abs;
  if (isAbsolute(ref)) fail(`File not found: ${abs}`);
  return ref;
}

/** Parsed JSON, or a failure naming what was being read. */
function json(value: string, what: string): unknown {
  try {
    return JSON.parse(value);
  } catch (e) {
    fail(`${what} is not valid JSON: ${(e as Error).message}`);
  }
}

/** Every `{ "path": … }` file reference in a request, resolved as `assetPath` does; the rest untouched. */
function resolveFileRefs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(resolveFileRefs);
  if (typeof value !== "object" || value === null) return value;
  const entries = Object.entries(value);
  if (
    entries.length === 1 &&
    entries[0]![0] === "path" &&
    typeof entries[0]![1] === "string"
  )
    return { path: assetPath(entries[0]![1]) };
  return Object.fromEntries(
    entries.map(([key, item]) => [key, resolveFileRefs(item)]),
  );
}

/**
 * Where generated files go: a path spelled as one on disk
 * (absolute, or starting with `.`) resolves against the working directory;
 * anything else is a library path, passed through for the app to resolve in
 * the open project.
 */
function libraryOrDiskPath(ref: string): string {
  return isAbsolute(ref) || ref.startsWith(".") ? resolve(ref) : ref;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTokensObjectShape(value: unknown): value is FrameDesignTokens {
  return (
    isRecord(value) &&
    isRecord(value.safeArea) &&
    isRecord(value.typography) &&
    isRecord(value.motion) &&
    isRecord(value.captions) &&
    isRecord(value.colors)
  );
}

function isExistingDirectory(absDir: string): boolean {
  if (!existsSync(absDir)) return false;
  try {
    return statSync(absDir).isDirectory();
  } catch {
    return false;
  }
}

export function createCliProgram(deps: CliDeps = {}): Command {
  const writeOut = deps.stdout ?? ((line: string) => console.log(line));
  const writeErr = deps.stderr ?? ((line: string) => console.error(line));
  const setExitCode =
    deps.setExitCode ??
    ((code: number) => {
      process.exitCode = code;
    });
  const service = createOrbitalService({
    call: deps.call,
    signal: deps.signal,
  });

  function emitEnvelope(
    envelope: CliEnvelope<unknown>,
    useJson?: boolean,
  ): void {
    setExitCode(envelope.exitCode);
    if (useJson) {
      writeOut(serializePlainJson(envelope));
      return;
    }
    if (envelope.status === "ok" || envelope.data !== undefined) {
      writeOut(serializePlainJson(envelope.data));
      return;
    }
    writeErr(stripAnsi(envelope.error?.message ?? "Command failed"));
  }

  const program = new Command();

  program
    .name("orbital")
    .description(
      `The ${APP_NAME} CLI (orbital): understand, inspect, and render compositions.
Analyze video/audio/images and compose assets.
Use for any media analysis or video editing task. No ffmpeg needed.`,
    )
    .version(version)
    .option("--project <dir>", "the open project to work in, when several are open (default: $ORBITAL_PROJECT, then the one the working directory is in)")
    .hook("preAction", () => {
      const { project } = program.opts<{ project?: string }>();
      if (project !== undefined) process.env.ORBITAL_PROJECT = resolve(project);
    });

  program
    .command("open")
    .description(
      `Launch ${APP_NAME} (or surface the running instance) and open a .orbital file or project folder. A new folder is initialized as a project. Prints the project's id, display name, and folder. Run this once before commands that need an open project.`,
    )
    .argument(
      "[path]",
      `${field("open", "dir")} (default: none — just launch the app)`,
    )
    .option(
      "-b, --background",
      "launch or keep the app in the background, without raising a window",
    )
    .option(
      "--timeout <ms>",
      "abort open if it does not finish within <ms> milliseconds",
    )
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(
      async (
        path: string | undefined,
        opts: { background?: boolean; timeout?: string; json?: boolean },
      ) => {
        const envelope = await service.open({
          path,
          background: opts.background,
          timeout: opts.timeout,
        });
        emitEnvelope(envelope, opts.json);
      },
    );

  const blender = program
    .command("blender")
    .description("Run the optional Blender Motion Graphics external renderer.");

  blender
    .command("doctor")
    .description("Check Blender Motion Graphics dependencies without installing anything.")
    .option("--skill-dir <path>", "path to the cloned Blender Motion Graphics skill")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(async (opts: { skillDir?: string; json?: boolean }) => {
      const commandName = "blender doctor";
      try {
        const skillDir = resolveBlenderMotionSkillDir(opts.skillDir);
        const command = buildBlenderMotionArgs("doctor", skillDir, skillDir);
        const result = await runBlenderMotionCommand(command, {
          signal: deps.signal,
          onOutput: opts.json ? undefined : (chunk) => writeErr(chunk.trimEnd()),
        });
        emitEnvelope(
          result.code === 0
            ? createSuccessEnvelope(commandName, { action: "doctor", skillDir, output: result.output.trim().slice(-4000) })
            : createErrorEnvelope(commandName, "render_error", "BLENDER_DOCTOR_FAILED", result.output.trim() || "Blender doctor failed.", "Install the missing dependencies only after user confirmation."),
          opts.json,
        );
      } catch (error) {
        emitEnvelope(createErrorEnvelope(commandName, "input_error", "BLENDER_SKILL_NOT_CONFIGURED", (error as Error).message, "Pass --skill-dir <path> or set ORBITAL_BLENDER_SKILL."), opts.json);
      }
    });

  blender
    .command("create")
    .description("Create a Blender film workspace from the external skill template.")
    .argument("<name>", "film name")
    .option("--where <path>", "parent directory for the film workspace", ".")
    .option("--skill-dir <path>", "path to the cloned Blender Motion Graphics skill")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(async (name: string, opts: { where?: string; skillDir?: string; json?: boolean }) => {
      const commandName = "blender create";
      try {
        const skillDir = resolveBlenderMotionSkillDir(opts.skillDir);
        const where = requireAbsoluteDirectory(opts.where ?? ".", "Film parent directory");
        const command = buildBlenderMotionArgs("create", skillDir, where, undefined, name);
        const result = await runBlenderMotionCommand(command, { signal: deps.signal });
        const data = { action: "create", skillDir, where, name, code: result.code, output: result.output.trim().slice(-4000) };
        emitEnvelope(result.code === 0 ? createSuccessEnvelope(commandName, data) : createErrorEnvelope(commandName, "render_error", "BLENDER_CREATE_FAILED", result.output.trim() || "Film workspace creation failed."), opts.json);
      } catch (error) {
        emitEnvelope(createErrorEnvelope(commandName, "input_error", "BLENDER_CREATE_INPUT", (error as Error).message), opts.json);
      }
    });

  blender
    .command("import")
    .description("Copy a completed Blender render into an Orbital project's assets directory.")
    .argument("<film-dir>", "Blender film workspace")
    .argument("<project-dir>", "Orbital project directory")
    .option("--source <path>", "rendered file relative to the film workspace", "out/full/film.mov")
    .option("--asset <path>", "asset path relative to the project's assets directory")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(async (filmDir: string, projectDir: string, opts: { source?: string; asset?: string; json?: boolean }) => {
      const commandName = "blender import";
      try {
        const film = requireAbsoluteDirectory(filmDir, "Film workspace");
        const project = requireAbsoluteDirectory(projectDir, "Orbital project");
        const imported = await importBlenderRender(film, project, opts.source, opts.asset);
        emitEnvelope(createSuccessEnvelope(commandName, { action: "import", ...imported }), opts.json);
      } catch (error) {
        emitEnvelope(createErrorEnvelope(commandName, "input_error", "BLENDER_IMPORT_INPUT", (error as Error).message), opts.json);
      }
    });

  blender
    .command("render")
    .description("Render a Blender film workspace at glance, small, or full quality.")
    .argument("<film-dir>", "Blender film workspace")
    .option("-q, --quality <quality>", "glance, small, or full", "glance")
    .option("--skill-dir <path>", "path to the cloned Blender Motion Graphics skill")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(async (filmDir: string, opts: { quality?: string; skillDir?: string; json?: boolean }) => {
      const commandName = "blender render";
      try {
        const skillDir = resolveBlenderMotionSkillDir(opts.skillDir);
        const target = requireAbsoluteDirectory(filmDir, "Film workspace");
        const command = buildBlenderMotionArgs("render", skillDir, target, opts.quality);
        const run = {
          signal: deps.signal,
          onOutput: opts.json ? undefined : (chunk: string) => writeErr(chunk.trimEnd()),
        };
        let result = await runBlenderMotionCommand(command, run);
        // Only `glance` joins its own pictures; the others stop at the frames.
        if (result.code === 0 && opts.quality !== "glance" && !deps.signal?.aborted) {
          result = await runBlenderMotionCommand(buildBlenderMotionArgs("join", skillDir, target, opts.quality), run);
        }
        const data = { action: "render", skillDir, filmDir: target, quality: opts.quality, code: result.code, output: result.output.trim().slice(-4000) };
        emitEnvelope(result.code === 0 ? createSuccessEnvelope(commandName, data) : createErrorEnvelope(commandName, "render_error", "BLENDER_RENDER_FAILED", result.output.trim().slice(-4000) || "Blender render failed.", "Inspect the render log and retry the individual shot."), opts.json);
      } catch (error) {
        emitEnvelope(createErrorEnvelope(commandName, "input_error", "BLENDER_RENDER_INPUT", (error as Error).message), opts.json);
      }
    });

  blender.command("mcp")
    .description("Connect an MCP client over stdio to one running local Blender session.")
    .requiredOption("--pid <pid>", "PID of Blender with the rust-blender-mcp bridge enabled")
    .option("--edit", "allow typed scene edits and file writes in this session")
    .option("--mcp-bin <path>", "path to the rust-blender-mcp executable")
    .action(async (opts: { pid: string; edit?: boolean; mcpBin?: string }) => {
      try {
        setExitCode(await runBlenderMcp({ ...opts, signal: deps.signal }));
      } catch (error) {
        const { exitCode, message } = classifyCliError(error);
        writeErr(stripAnsi(message));
        setExitCode(exitCode);
      }
    });

  const bob = blender.command("bob").description("Use BOB to preview a scene or hand it off to Blender.");

  async function runBobAction(command: string, json: boolean | undefined, action: () => Promise<unknown>) {
    try {
      emitEnvelope(createSuccessEnvelope(command, await action()), json);
    } catch (error) {
      const { status, code, message, remediation } = classifyCliError(error);
      emitEnvelope(createErrorEnvelope(command, status, code, message, remediation), json);
    }
  }

  bob.command("preview")
    .description("Build a self-contained GLB and a quick PNG preview from a BOB script.")
    .argument("<script>", "BOB .pipe source file")
    .requiredOption("--out-dir <path>", "new directory for the GLB and PNG")
    .option("--bob-bin <path>", "path to the BOB executable")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action((script: string, opts: { outDir: string; bobBin?: string; json?: boolean }) =>
      runBobAction("blender bob preview", opts.json, () => previewBobScene(script, opts.outDir, {
        bobBin: opts.bobBin, signal: deps.signal,
      })));

  bob.command("to-blender")
    .description("Convert a BOB scene to a new editable, packed Blender file.")
    .argument("<scene>", "BOB .pipe source or exported .glb scene")
    .requiredOption("--out <path>", "new .blend destination file")
    .option("--importer <path>", "path to the BOB checkout's tools/blender/bob_import.py")
    .option("--bob-bin <path>", "path to the BOB executable for .pipe input")
    .option("--blender-bin <path>", "path to the Blender executable")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action((scene: string, opts: { out: string; importer?: string; bobBin?: string; blenderBin?: string; json?: boolean }) =>
      runBobAction("blender bob to-blender", opts.json, () => convertBobScene(scene, opts.out, {
        importer: opts.importer, bobBin: opts.bobBin, blenderBin: opts.blenderBin, signal: deps.signal,
      })));

  program
    .command("mcp")
    .description(
      `Serve ${APP_NAME}'s MCP server over stdio, for agents that cannot connect to it by URL (Claude Desktop). Launches the app in the background if it is not running. Agents that speak Streamable HTTP should use ${configuredMcpUrl()} directly.`,
    )
    .option("--url <url>", "MCP endpoint URL (defaults to the stable local endpoint)")
    .action((opts: { url?: string }) => runProxy(opts.url).catch(appError));

  program
    .command("context")
    .alias("ctx")
    .description(describe("context"))
    .option(
      "--dir <path>",
      "collect project context offline from a local project directory",
    )
    .option(
      "--timeout <ms>",
      "abort context if it does not finish within <ms> milliseconds",
    )
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(
      async (opts: { dir?: string; timeout?: string; json?: boolean }) => {
        if (opts.dir !== undefined) {
          const absDir = resolve(opts.dir);
          if (!isExistingDirectory(absDir)) {
            emitEnvelope(
              createErrorEnvelope(
                "context",
                "input_error",
                "PROJECT_DIR_NOT_FOUND",
                `Project directory not found: ${absDir}`,
                "Pass a valid path to an existing project directory with --dir <path>.",
              ),
              opts.json,
            );
            return;
          }
          try {
            const snapshot = await collectProjectContext(absDir);
            emitEnvelope(createSuccessEnvelope("context", snapshot), opts.json);
          } catch (error) {
            const classified = classifyCliError(error);
            emitEnvelope(
              createErrorEnvelope(
                "context",
                classified.status,
                classified.code,
                stripAnsi(classified.message),
                classified.remediation ??
                  "Verify the project directory is readable and retry.",
              ),
              opts.json,
            );
          }
          return;
        }

        const envelope = await service.context({ timeout: opts.timeout });
        emitEnvelope(envelope, opts.json);
      },
    );

  program
    .command("loop")
    .description(
      "Run a read-only preflight inspection of the agent production loop for a project directory.",
    )
    .argument("<dir>", "project directory to inspect")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(async (dir: string, opts: { json?: boolean }) => {
      const absDir = resolve(dir);
      if (!isExistingDirectory(absDir)) {
        emitEnvelope(
          createErrorEnvelope(
            "loop",
            "input_error",
            "PROJECT_DIR_NOT_FOUND",
            `Project directory not found: ${absDir}`,
            "Pass a valid path to an existing project directory.",
          ),
          opts.json,
        );
        return;
      }

      const { context, summary } = await runAgentProductionLoop(absDir, {
        plan: () => {},
        edit: () => ({
          changedFiles: [],
          warnings: [
            "Read-only preflight mode: no source files were modified.",
          ],
        }),
        check: (ctx) => {
          if (ctx.entryFile === null) {
            return {
              ok: false,
              errors: [
                "Missing entry file (expected index.tsx, index.ts, index.jsx, or index.js).",
              ],
            };
          }
          const warnings: string[] = [];
          if (ctx.composition === null) {
            warnings.push(
              "No composition metadata found (composition.json or package.json#orbital).",
            );
          }
          if (ctx.frameMd === null) {
            warnings.push("No FRAME.md or docs/brand/FRAME.md found.");
          }
          return { ok: true, warnings };
        },
        capture: () => ({
          outputs: [],
          warnings: ["Preflight mode: capture skipped (no active renderer)."],
        }),
        inspect: () => ({
          ok: true,
          warnings: [
            "Preflight mode: visual inspection requires captured frame outputs.",
          ],
        }),
      });

      const readiness = {
        hasEntryFile: context.entryFile !== null,
        hasComposition: context.composition !== null,
        hasAssets: context.assets !== null,
        hasFrameMd: context.frameMd !== null,
        preflightCheckPassed: summary.completedStages.includes("check"),
      };

      emitEnvelope(
        createSuccessEnvelope("loop", {
          stages: [...PRODUCTION_LOOP_STAGES],
          readiness,
          context,
          summary,
        }),
        opts.json,
      );
    });

  program
    .command("capture")
    .description(describe("capture"))
    .argument("<id>", field("capture", "id"))
    .option("-t, --times <time...>", field("capture", "times"))
    .option("--sample-count <n>", field("capture", "sampleCount"), numeric)
    .option("-S, --separate", field("capture", "separate"))
    .option("--per-sheet <n>", field("capture", "perSheet"), numeric)
    .option("--check", field("capture", "check"))
    .option("--resolution <height>", field("capture", "resolution"), numeric)
    .option("--format <format>", "capture image format: png, jpeg, or webp")
    .option("--quality <quality>", "JPEG/WebP quality from 0 to 1", numeric)
    .option("-o, --output <dir>", field("capture", "output"))
    .option(
      "--timeout <ms>",
      "abort capture if it does not finish within <ms> milliseconds",
    )
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(
      async (
        id: string,
        opts: Omit<ToolInput<"capture">, "id"> & {
          json?: boolean;
          timeout?: string;
        },
      ) => {
        const { json: useJson, ...rest } = opts;
        const envelope = await service.capture({ id, ...rest });
        emitEnvelope(envelope, useJson);
      },
    );

  program
    .command("export")
    .description(describe("export"))
    .argument("<id>", field("export", "id"))
    .argument("[output]", field("export", "path"))
    .option(
      "--timeout <ms>",
      "abort export if it does not finish within <ms> milliseconds",
    )
    .option("--preset <preset>", "render preset: preview, draft, or final")
    .option(
      "--start-frame <frame>",
      "inclusive start frame for a partial render",
      numeric,
    )
    .option(
      "--end-frame <frame>",
      "exclusive end frame for a partial render",
      numeric,
    )
    .option("--no-audio", "disable audio for a faster visual-only render")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(
      async (
        id: string,
        output: string | undefined,
        opts: {
          json?: boolean;
          timeout?: string;
          preset?: "preview" | "draft" | "final";
          startFrame?: number;
          endFrame?: number;
          noAudio?: boolean;
        },
      ) => {
        const envelope = await service.render({
          id,
          output,
          timeout: opts.timeout,
          preset: opts.preset,
          startFrame: opts.startFrame,
          endFrame: opts.endFrame,
          noAudio: opts.noAudio,
          commandName: "export",
        });
        emitEnvelope(envelope, opts.json);
      },
    );

  program
    .command("render")
    .description(
      `${describe("export")} Supports --json, --timeout, and --props with contract exit codes.`,
    )
    .argument("<id>", field("export", "id"))
    .argument("[output]", field("export", "path"))
    .option(
      "--props <file>",
      "path to a JSON file containing composition input props",
    )
    .option(
      "--timeout <ms>",
      "abort render if it does not finish within <ms> milliseconds",
    )
    .option("--preset <preset>", "render preset: preview, draft, or final")
    .option(
      "--start-frame <frame>",
      "inclusive start frame for a partial render",
      numeric,
    )
    .option(
      "--end-frame <frame>",
      "exclusive end frame for a partial render",
      numeric,
    )
    .option("--no-audio", "disable audio for a faster visual-only render")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(
      async (
        id: string,
        output: string | undefined,
        opts: {
          props?: string;
          json?: boolean;
          timeout?: string;
          preset?: "preview" | "draft" | "final";
          startFrame?: number;
          endFrame?: number;
          noAudio?: boolean;
        },
      ) => {
        const envelope = await service.render({
          id,
          output,
          propsFile: opts.props,
          timeout: opts.timeout,
          preset: opts.preset,
          startFrame: opts.startFrame,
          endFrame: opts.endFrame,
          noAudio: opts.noAudio,
          commandName: "render",
        });
        emitEnvelope(envelope, opts.json);
      },
    );

  program
    .command("batch")
    .alias("produce")
    .description(
      "Render a JSON batch manifest headlessly through dapi with bounded concurrency and per-job timing/hash metadata.",
    )
    .argument(
      "<manifest>",
      "JSON file with { project, jobs: [{ id, output, propsFile? | props?, preset?, startFrame?, endFrame?, noAudio? }] }",
    )
    .option(
      "--continue-on-error",
      "continue rendering later jobs after a failed job",
    )
    .option(
      "--resume",
      "skip jobs whose output file already exists and has non-zero size",
    )
    .option(
      "--concurrency <n>",
      "maximum number of render jobs in flight (default: 1)",
      numeric,
    )
    .option(
      "--timeout <ms>",
      "abort each open or render call if it does not finish within <ms> milliseconds",
    )
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(
      async (
        manifestPath: string,
        opts: {
          continueOnError?: boolean;
          resume?: boolean;
          concurrency?: number;
          timeout?: string;
          json?: boolean;
        },
      ) => {
        let loaded: {
          file: string;
          manifest: { project: string; jobs: BatchJob[] };
        };
        try {
          loaded = loadBatchManifest(manifestPath);
        } catch (error) {
          const classified = classifyCliError(error);
          emitEnvelope(
            createErrorEnvelope(
              "batch",
              classified.status,
              classified.code,
              stripAnsi(classified.message),
              classified.remediation ?? "Fix the batch manifest and retry.",
            ),
            opts.json,
          );
          return;
        }

        const opened = await service.open({
          path: loaded.manifest.project,
          background: true,
          timeout: opts.timeout,
        });
        if (opened.status !== "ok") {
          emitEnvelope(
            {
              ...opened,
              command: "batch",
              error: opened.error
                ? {
                    ...opened.error,
                    message: `Could not open batch project: ${opened.error.message}`,
                  }
                : opened.error,
            },
            opts.json,
          );
          return;
        }

        const jobs: Array<Record<string, unknown>> = [];
        const requestedConcurrency = opts.concurrency ?? 1;
        if (
          !Number.isSafeInteger(requestedConcurrency) ||
          requestedConcurrency < 1 ||
          requestedConcurrency > 16
        ) {
          emitEnvelope(
            createErrorEnvelope(
              "batch",
              "input_error",
              "INVALID_CONCURRENCY",
              "--concurrency must be an integer from 1 to 16.",
              "Pass a bounded worker count such as --concurrency 2.",
            ),
            opts.json,
          );
          return;
        }

        // The default remains sequential because the renderer may share GPU resources.
        // Explicit concurrency enables independent jobs while keeping a hard upper bound.
        let nextIndex = 0;
        const renderOne = async (
          index: number,
        ): Promise<Record<string, unknown>> => {
          const job = loaded.manifest.jobs[index]!;
          const startedAt = Date.now();
          try {
            if (opts.resume) {
              try {
                const existing = statSync(job.output);
                if (existing.isFile() && existing.size > 0) {
                  return {
                    index,
                    id: job.id,
                    output: job.output,
                    status: "resumed",
                    timing: inspectBatchOutput(job.output, startedAt),
                  };
                }
              } catch {
                // Missing output is the normal render path.
              }
            }
            ensureBatchOutputDirectory(job.output);
            const inputProps =
              job.propsFile === undefined
                ? job.props
                : readBatchProps(job.propsFile);
            const result = await service.render({
              id: job.id,
              output: job.output,
              inputProps,
              preset: job.preset,
              startFrame: job.startFrame,
              endFrame: job.endFrame,
              noAudio: job.noAudio,
              timeout: opts.timeout,
              commandName: "batch",
            });
            const timing = inspectBatchOutput(job.output, startedAt);
            if (result.status === "ok") {
              return {
                index,
                id: job.id,
                output: job.output,
                status: "ok",
                result: result.data,
                timing,
              };
            }
            return {
              index,
              id: job.id,
              output: job.output,
              status: "failed",
              error: result.error,
              ...(result.data === undefined ? {} : { result: result.data }),
              timing,
            };
          } catch (error) {
            const classified = classifyCliError(error);
            return {
              index,
              id: job.id,
              output: job.output,
              status: "failed",
              error: createErrorEnvelope(
                "batch",
                classified.status,
                classified.code,
                stripAnsi(classified.message),
                classified.remediation ?? "Fix the batch job inputs and retry.",
              ).error,
              timing: inspectBatchOutput(job.output, startedAt),
            };
          }
        };
        const worker = async (): Promise<void> => {
          while (true) {
            const index = nextIndex++;
            if (index >= loaded.manifest.jobs.length) return;
            const result = await renderOne(index);
            jobs[index] = result;
            if (result.status === "failed" && !opts.continueOnError) return;
          }
        };
        await Promise.all(
          Array.from(
            {
              length: Math.min(
                requestedConcurrency,
                loaded.manifest.jobs.length,
              ),
            },
            () => worker(),
          ),
        );
        // Keep response ordering stable and exclude jobs after an early failure.
        const firstFailure = loaded.manifest.jobs.findIndex(
          (_, i) => jobs[i]?.status === "failed" && !opts.continueOnError,
        );
        if (firstFailure >= 0) jobs.splice(firstFailure + 1);
        const attemptedJobs = jobs.filter(Boolean);

        const succeeded = attemptedJobs.filter(
          (job) => job.status === "ok" || job.status === "resumed",
        ).length;
        const resumed = attemptedJobs.filter(
          (job) => job.status === "resumed",
        ).length;
        const failed = attemptedJobs.length - succeeded;
        const data = {
          manifest: loaded.file,
          project: loaded.manifest.project,
          total: loaded.manifest.jobs.length,
          attempted: attemptedJobs.length,
          succeeded,
          resumed,
          failed,
          jobs: attemptedJobs,
        };
        if (failed === 0) {
          emitEnvelope(createSuccessEnvelope("batch", data), opts.json);
          return;
        }
        emitEnvelope(
          {
            ...createErrorEnvelope(
              "batch",
              "render_error",
              "BATCH_FAILED",
              `${failed} of ${loaded.manifest.jobs.length} batch job(s) failed.`,
              "Inspect the failed job errors and retry the batch after fixing the project or output paths.",
            ),
            data,
          },
          opts.json,
        );
      },
    );

  program
    .command("check")
    .description(
      `${describe("check")} Exits 3 (or 1 in legacy mode) when an error-severity issue is found.`,
    )
    .argument("<id>", field("check", "id"))
    .option(
      "--timeout <ms>",
      "abort check if it does not finish within <ms> milliseconds",
    )
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(async (id: string, opts: { json?: boolean; timeout?: string }) => {
      const envelope = await service.check({ id, timeout: opts.timeout });
      emitEnvelope(envelope, opts.json);
    });

  program
    .command("history")
    .description(
      "Show recent project or git revision history for the workspace.",
    )
    .option(
      "--dir <path>",
      "project directory to inspect (default: current directory)",
    )
    .option("--limit <n>", "maximum number of history entries to return")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(async (opts: { dir?: string; limit?: string; json?: boolean }) => {
      const envelope = await service.history({
        dir: opts.dir,
        limit: opts.limit,
      });
      emitEnvelope(envelope, opts.json);
    });

  const registryCmd = program
    .command("registry")
    .description(
      "Search and copy source-editable Orbital blocks into a project.",
    );

  registryCmd
    .command("search")
    .description("Search available standalone Orbital blocks.")
    .argument("[query]", "optional search query")
    .option("--category <cat>", "filter blocks by category")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(
      (
        query: string | undefined,
        opts: { category?: string; json?: boolean },
      ) => {
        try {
          const blocks = searchRegistry(query, { category: opts.category });
          emitEnvelope(
            createSuccessEnvelope("registry search", {
              schemaVersion: REGISTRY_SCHEMA_VERSION,
              blocks,
            }),
            opts.json,
          );
        } catch (error) {
          const classified = classifyCliError(error);
          emitEnvelope(
            createErrorEnvelope(
              "registry search",
              classified.status,
              classified.code,
              stripAnsi(classified.message),
              classified.remediation ??
                "Restore docs/blocks and run `orbital registry search --json` again.",
            ),
            opts.json,
          );
        }
      },
    );

  registryCmd
    .command("add")
    .description(
      "Copy a standalone editable block's source files into a project.",
    )
    .argument("<blockId>", "registry block identifier")
    .option(
      "--dir <projectDir>",
      "project directory to copy block source into",
      ".",
    )
    .option(
      "--target <relDir>",
      "relative target directory inside the project",
      "src/blocks",
    )
    .option("--overwrite", "overwrite existing files at the target path")
    .option("--json", "emit versioned CLI JSON envelope output")
    .action(
      async (
        blockId: string,
        opts: {
          dir: string;
          target: string;
          overwrite?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          const result = await addRegistryBlock(blockId, opts.dir, {
            targetDir: opts.target,
            overwrite: opts.overwrite,
          });
          emitEnvelope(
            createSuccessEnvelope("registry add", result),
            opts.json,
          );
        } catch (error) {
          const classified = classifyCliError(error);
          emitEnvelope(
            createErrorEnvelope(
              "registry add",
              classified.status,
              classified.code,
              stripAnsi(classified.message),
              classified.remediation ??
                "Run `orbital registry search --json` and retry.",
            ),
            opts.json,
          );
        }
      },
    );

  const tokensCmd = program
    .command("tokens")
    .description("Inspect and validate Orbital frame design tokens.");

  tokensCmd
    .command("validate")
    .description(
      "Validate a design tokens JSON file or the default frame design tokens.",
    )
    .argument(
      "[file]",
      "path to a design tokens JSON file (default: built-in DEFAULT_FRAME_TOKENS)",
    )
    .option("--json", "emit versioned CLI JSON envelope output")
    .action((file: string | undefined, opts: { json?: boolean }) => {
      let tokens: FrameDesignTokens = DEFAULT_FRAME_TOKENS;
      let source = "default";

      if (file !== undefined) {
        const absPath = resolve(file);
        source = absPath;
        if (!existsSync(absPath)) {
          emitEnvelope(
            createErrorEnvelope(
              "tokens validate",
              "input_error",
              "TOKENS_FILE_NOT_FOUND",
              `Tokens file not found: ${absPath}`,
              "Pass a valid path to an existing JSON file, or omit [file] to validate DEFAULT_FRAME_TOKENS.",
            ),
            opts.json,
          );
          return;
        }

        let raw: string;
        try {
          raw = readFileSync(absPath, "utf8");
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          emitEnvelope(
            createErrorEnvelope(
              "tokens validate",
              "input_error",
              "TOKENS_READ_ERROR",
              stripAnsi(`Failed to read tokens file ${absPath}: ${msg}`),
              "Ensure the tokens file is readable.",
            ),
            opts.json,
          );
          return;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          emitEnvelope(
            createErrorEnvelope(
              "tokens validate",
              "input_error",
              "INVALID_TOKENS_JSON",
              stripAnsi(`Invalid JSON in tokens file ${absPath}: ${msg}`),
              "Ensure the tokens file contains valid JSON.",
            ),
            opts.json,
          );
          return;
        }

        if (!isTokensObjectShape(parsed)) {
          emitEnvelope(
            createErrorEnvelope(
              "tokens validate",
              "input_error",
              "INVALID_TOKENS_SHAPE",
              `Tokens file ${absPath} must be a JSON object with safeArea, typography, motion, captions, and colors sections.`,
              "Provide a complete FrameDesignTokens JSON object.",
            ),
            opts.json,
          );
          return;
        }
        tokens = parsed;
      }

      const result = validateDesignTokens(tokens);
      const payload = { source, ...result };
      if (result.ok) {
        emitEnvelope(
          createSuccessEnvelope("tokens validate", payload),
          opts.json,
        );
        return;
      }

      emitEnvelope(
        {
          ...createErrorEnvelope(
            "tokens validate",
            "render_error",
            "DESIGN_TOKEN_VIOLATION",
            `Design token validation failed with ${result.issues.length} issue(s).`,
            "Fix the reported token violations and re-run `orbital tokens validate`.",
          ),
          data: payload,
        },
        opts.json,
      );
    });

  program
    .command("probe")
    .description(describe("probe"))
    .argument("<path>", field("probe", "path"))
    .action((ref: string) => run("probe", { path: assetPath(ref) }));

  program
    .command("transcribe")
    .description(describe("transcribe"))
    .argument("<path>", field("transcribe", "path"))
    .option("-o, --output <path>", field("transcribe", "output"))
    .action((ref: string, opts: Omit<ToolInput<"transcribe">, "path">) =>
      run("transcribe", {
        path: assetPath(ref),
        ...opts,
        output: opts.output && resolve(opts.output),
      }),
    );

  program
    .command("grab")
    .alias("sample")
    .description(describe("grab"))
    .argument("<path>", field("grab", "path"))
    .option("-t, --times <time...>", field("grab", "times"))
    .option("-c, --count <n>", field("grab", "count"), numeric)
    .option("-a, --auto", field("grab", "auto"))
    .option("-s, --start <time>", field("grab", "start"))
    .option("-e, --end <time>", field("grab", "end"))
    .option("-q, --quality <preset>", field("grab", "quality"))
    .option("-S, --separate", field("grab", "separate"))
    .option("--per-sheet <n>", field("grab", "perSheet"), numeric)
    .option("--uncapped", field("grab", "uncapped"))
    .option("-o, --output <dir>", field("grab", "output"))
    .action((ref: string, opts: Omit<ToolInput<"grab">, "path">) =>
      run("grab", {
        path: assetPath(ref),
        ...opts,
        output: opts.output && resolve(opts.output),
      }),
    );

  program
    .command("filmstrip")
    .alias("film")
    .description(describe("filmstrip"))
    .argument("<path>", field("filmstrip", "path"))
    .option("-s, --start <time>", field("filmstrip", "start"))
    .option("-e, --end <time>", field("filmstrip", "end"))
    .option("-x, --scale <factor>", field("filmstrip", "scale"), numeric)
    .option("-o, --output <path>", field("filmstrip", "output"))
    .action((ref: string, opts: Omit<ToolInput<"filmstrip">, "path">) =>
      run("filmstrip", {
        path: assetPath(ref),
        ...opts,
        output: opts.output && resolve(opts.output),
      }),
    );

  program
    .command("waveform")
    .alias("wave")
    .description(describe("waveform"))
    .argument("<path>", field("waveform", "path"))
    .option("-s, --start <time>", field("waveform", "start"))
    .option("-e, --end <time>", field("waveform", "end"))
    .option("-x, --scale <factor>", field("waveform", "scale"), numeric)
    .option("-o, --output <path>", field("waveform", "output"))
    .action((ref: string, opts: Omit<ToolInput<"waveform">, "path">) =>
      run("waveform", {
        path: assetPath(ref),
        ...opts,
        output: opts.output && resolve(opts.output),
      }),
    );

  program
    .command("listen")
    .description(describe("listen"))
    .argument("<path>", field("listen", "path"))
    .option("-p, --prompt <str>", field("listen", "prompt"))
    .option("-s, --start <time>", field("listen", "start"))
    .option("-e, --end <time>", field("listen", "end"))
    .action((ref: string, opts: Omit<ToolInput<"listen">, "path">) =>
      run("listen", { path: assetPath(ref), ...opts }),
    );

  program
    .command("generate")
    .alias("gen")
    .description(describe("generate"))
    .addArgument(
      new Argument(
        "[model]",
        `${field("generate", "model")}; with --provider it may be left out: the provider's default model runs`,
      ).choices(toolByName("generate").input.shape.model.options),
    )
    .argument(
      "[fields]",
      `the model's other fields as one JSON object, e.g. '{"aspectRatio":"16:9","images":[{"path":"./ref.png"}]}'; a { "path" } that exists relative to the working directory is sent as its absolute path; an "audio" field also takes { "scene": "<id>" }, the scene's mix`,
    )
    .option(
      "-p, --prompt <text>",
      "the request's `prompt`, without JSON quoting; wins over one in the fields",
    )
    .option(
      "-o, --output <path>",
      `${field("generate", "output")}; a path starting with . resolves against the working directory`,
    )
    .option("--provider <provider>", field("generate", "provider"))
    .option("--max-credits <n>", field("generate", "maxCredits"), numeric)
    .option("--estimate", field("generate", "estimate"))
    .action(
      (
        named: ToolInput<"generate">["model"] | undefined,
        fields: string | undefined,
        opts: {
          prompt?: string;
          provider?: ToolInput<"generate">["provider"];
          output?: string;
          maxCredits?: number;
          estimate?: boolean;
        },
      ) => {
        // A provider's default model is the first its catalog lists.
        const model =
          named ??
          (opts.provider === undefined
            ? undefined
            : (byokDefaultModel(opts.provider)
                .id as ToolInput<"generate">["model"]));
        if (model === undefined)
          fail("a model is required (or --provider, for its default model).");
        const parsed = fields === undefined ? {} : json(fields, "fields");
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          Array.isArray(parsed)
        )
          fail("fields must be a JSON object.");
        // BYOK refuses Cloud-only flags before any path is resolved.
        const early = {
          ...parsed,
          provider:
            opts.provider ?? (parsed as { provider?: unknown }).provider,
          estimate:
            opts.estimate ?? (parsed as { estimate?: unknown }).estimate,
          maxCredits:
            opts.maxCredits ?? (parsed as { maxCredits?: unknown }).maxCredits,
        };
        if (isByokCall("generate", early)) {
          try {
            rejectCloudOnly(early);
          } catch (e) {
            fail((e as Error).message);
          }
        }
        const request = resolveFileRefs(parsed) as Record<string, unknown>;
        return run("generate", {
          ...request,
          model,
          ...(opts.provider === undefined ? {} : { provider: opts.provider }),
          ...(opts.prompt === undefined ? {} : { prompt: opts.prompt }),
          output: opts.output && libraryOrDiskPath(opts.output),
          maxCredits: opts.maxCredits,
          estimate: opts.estimate,
        });
      },
    );

  program
    .command("job")
    .description(
      `${describe("job")} Exits 1 when the job failed or was canceled.`,
    )
    .argument("<id>", field("job", "id"))
    .option("--cancel", field("job", "cancel"))
    .action(async (id: string, opts: { cancel?: boolean }) => {
      const output = await call("job", { id, cancel: opts.cancel }).catch(
        appError,
      );
      console.log(JSON.stringify(output));
      if (output.status === "failed" || output.status === "canceled")
        process.exitCode = 1;
    });

  program
    .command("logs")
    .description(describe("logs"))
    .option("-n, --tail <n>", field("logs", "tail"), numeric)
    .option("-l, --level <level>", field("logs", "level"))
    .option("--since <ms>", field("logs", "since"), numeric)
    .option("-c, --contains <text>", field("logs", "contains"))
    .action((opts: ToolInput<"logs">) => run("logs", opts));

  program
    .command("outline")
    .description(describe("outline"))
    .argument("[id]", field("outline", "id"))
    .option("--depth <n>", field("outline", "depth"), numeric)
    .option("-s, --start <time>", field("outline", "start"))
    .option("-e, --end <time>", field("outline", "end"))
    .action((id: string | undefined, opts: Omit<ToolInput<"outline">, "id">) => run("outline", { id, ...opts }));

  program
    .command("screenshot")
    .description(describe("screenshot"))
    .option("-o, --output <dir>", field("screenshot", "output"))
    .action((opts: ToolInput<"screenshot">) =>
      run("screenshot", { output: opts.output && resolve(opts.output) }),
    );

  program
    .command("window")
    .description(describe("window"))
    .argument(
      "[state]",
      "show (and focus) or hide the window (default: leave it as it is)",
    )
    .action((state: string | undefined) => {
      if (state !== undefined && state !== "show" && state !== "hide")
        fail(`Expected show or hide, got "${state}".`);
      return run("window", {
        visible: state === undefined ? undefined : state === "show",
      });
    });

  program
    .command("report")
    .alias("issue")
    .description(describe("report"))
    .argument("[title]", field("report", "title"))
    .option(
      "--byok",
      "show local BYOK agent diagnostics without filing an issue",
    )
    .option("-b, --body <text>", field("report", "body"))
    .option("-c, --commands <cmd...>", field("report", "commands"))
    .option("--logs <n>", field("report", "logs"), numeric)
    .action(
      (
        title: string | undefined,
        {
          byok,
          ...opts
        }: Omit<ToolInput<"report">, "title"> & { byok?: boolean },
      ) => {
        if (byok) {
          if (title !== undefined || Object.keys(opts).length)
            fail("Use report --byok alone.");
          return run("logs", { byok: true });
        }
        if (!title) fail("A title is required to file an issue.");
        return run("report", { title, ...opts });
      },
    );

  program
    .command("fonts")
    .description(describe("fonts"))
    .option("-f, --family <pattern>", field("fonts", "family"))
    .option("-p, --provider <provider>", field("fonts", "provider"))
    .option("--popular", field("fonts", "popular"))
    .option("-w, --weights <weights...>", field("fonts", "weights"))
    .option("-s, --style <style>", field("fonts", "style"))
    .option("-l, --limit <n>", field("fonts", "limit"), numeric)
    .action((opts: ToolInput<"fonts">) => run("fonts", opts));

  return program;
}

const isVitestEntry = /(?:^|[\\/])vitest\b/i.test(process.argv[1] ?? "");
const isDirectRun = !isVitestEntry;

if (isDirectRun) {
  // Explicit argv convention: the packaged wrapper runs this bundle on
  // Electron in ELECTRON_RUN_AS_NODE mode, where commander would otherwise
  // detect Electron and drop the script path from argv.
  // The media commands used to sit under a `media` (`m`) group; drop that word so
  // scripts written against it (older projects' npm scripts) keep working.
  const argv = ["media", "m"].includes(process.argv[2] ?? "")
    ? process.argv.toSpliced(2, 1)
    : process.argv;
  const controller = new AbortController();
  const onSig = () => {
    process.exitCode = CLI_EXIT_CODES.CANCELLED;
    controller.abort("signal");
  };
  process.on("SIGINT", onSig);
  process.on("SIGTERM", onSig);

  const program = createCliProgram({ signal: controller.signal });
  program.parse(argv, { from: "node" });
}
