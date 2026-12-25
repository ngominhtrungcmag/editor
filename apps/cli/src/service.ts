/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { toolByName, type ToolInput, type ToolName, type ToolOutput } from "@orbital/dapi";
import { APP_NAME, call, isAppDown, launchApp, ping, waitForApp } from "./cli-client";
import {
  CLI_EXIT_CODES,
  CliInputError,
  classifyCliError,
  createErrorEnvelope,
  createSuccessEnvelope,
  executeWithTimeoutAndCancel,
  parseTimeoutMs,
  type CliEnvelope,
} from "./contract";

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;

/** Strips ANSI CSI escape sequences so CLI/service output is terminal-independent. */
export function stripAnsi(value: string): string {
  return value.replace(ANSI_ESCAPE_RE, "");
}

/** Serializes a value to single-line plain JSON free of ANSI escape sequences. */
export function serializePlainJson(value: unknown): string {
  return JSON.stringify(value, (_key, val) => (typeof val === "string" ? stripAnsi(val) : val));
}

export type HistoryEntry = {
  id: string;
  timestamp?: string;
  author?: string;
  message: string;
  source: "project" | "git";
};

export type HistoryResult = {
  dir: string;
  source: "project" | "git" | "empty";
  total: number;
  entries: HistoryEntry[];
};

export type OrbitalServiceDeps = {
  call?: typeof call;
  ping?: typeof ping;
  launchApp?: typeof launchApp;
  waitForApp?: typeof waitForApp;
  signal?: AbortSignal;
  cwd?: string;
};

export type OrbitalService = {
  open(params?: { path?: string; background?: boolean; timeout?: string }): Promise<CliEnvelope<unknown>>;
  context(params?: { timeout?: string }): Promise<CliEnvelope<ToolOutput<"context">>>;
  check(params: { id: string; timeout?: string }): Promise<CliEnvelope<ToolOutput<"check">>>;
  capture(params: ToolInput<"capture"> & { timeout?: string }): Promise<CliEnvelope<ToolOutput<"capture">>>;
  render(params: {
    id: string;
    output?: string;
    propsFile?: string;
    inputProps?: unknown;
    preset?: "preview" | "draft" | "final";
    startFrame?: number;
    endFrame?: number;
    noAudio?: boolean;
    timeout?: string;
    commandName?: string;
  }): Promise<CliEnvelope<ToolOutput<"export"> & { inputProps?: unknown }>>;
  history(params?: { dir?: string; limit?: number | string }): Promise<CliEnvelope<HistoryResult>>;
};

function loadPropsFile(filePath: string, cwd: string): unknown {
  const absPath = resolve(cwd, filePath);
  if (!existsSync(absPath)) {
    throw new CliInputError(
      `Props file not found: ${absPath}`,
      "PROPS_FILE_NOT_FOUND",
      "Pass a valid path to an existing JSON file with --props <file>.",
    );
  }

  let raw: string;
  try {
    raw = readFileSync(absPath, "utf8");
  } catch (err) {
    throw new CliInputError(
      `Failed to read props file ${absPath}: ${err instanceof Error ? err.message : String(err)}`,
      "PROPS_READ_ERROR",
      "Ensure the props file is readable.",
    );
  }

  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new CliInputError(
      `Invalid JSON in props file ${absPath}: ${err instanceof Error ? err.message : String(err)}`,
      "INVALID_PROPS_JSON",
      "Ensure the --props JSON file contains valid JSON.",
    );
  }
}

function parseHistoryLimit(raw: number | string | undefined): number {
  if (raw === undefined) return 20;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new CliInputError(
      `Invalid --limit "${String(raw)}": expected a positive integer.`,
      "INVALID_LIMIT",
      "Pass a positive integer for --limit, e.g. --limit 10.",
    );
  }
  return n;
}

function defaultRemediationFor(code: string, message: string): string {
  if (code === "APP_NOT_RUNNING" || /not running/i.test(message)) {
    return "Launch the Orbital app first with `orbital open`, then retry.";
  }
  if (code === "INVALID_INPUT") {
    return "Run with --help to inspect required arguments and option types.";
  }
  return "Inspect the error details, run `orbital check <id> --json`, and retry.";
}

function toErrorEnvelope(command: string, error: unknown): CliEnvelope<never> {
  const appDown = isAppDown(error);
  const wrapped = appDown
    ? new Error(`${APP_NAME} is not running. Launch the app first, then retry.`)
    : error;
  const classified = classifyCliError(wrapped);
  const code = appDown ? "APP_NOT_RUNNING" : classified.code;
  const message = stripAnsi(classified.message);
  const remediation = stripAnsi(
    classified.remediation && classified.remediation.trim().length > 0
      ? classified.remediation
      : defaultRemediationFor(code, message),
  );
  return createErrorEnvelope(command, classified.status, code, message, remediation);
}

function normalizeProjectHistoryEntries(raw: unknown): HistoryEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "object" && raw !== null && Array.isArray((raw as { entries?: unknown }).entries)
      ? (raw as { entries: unknown[] }).entries
      : null;

  if (!list) return [];

  return list
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item, idx) => ({
      id: typeof item.id === "string" && item.id.trim().length > 0 ? item.id : `entry-${idx + 1}`,
      ...(typeof item.timestamp === "string" ? { timestamp: item.timestamp } : {}),
      ...(typeof item.author === "string" ? { author: item.author } : {}),
      message:
        typeof item.message === "string"
          ? stripAnsi(item.message)
          : typeof item.summary === "string"
            ? stripAnsi(item.summary)
            : "Update",
      source: "project" as const,
    }));
}

/**
 * Shared Orbital CLI/agent/MCP service covering `open`, `context`, `check`,
 * `capture`, `render`, and `history` with `@orbital/dapi` schema validation
 * and versioned `CliEnvelope` responses.
 */
export function createOrbitalService(deps: OrbitalServiceDeps = {}): OrbitalService {
  const callFn = deps.call ?? call;
  const pingFn = deps.ping ?? ping;
  const launchAppFn = deps.launchApp ?? launchApp;
  const waitForAppFn = deps.waitForApp ?? waitForApp;
  const cwd = deps.cwd ?? process.cwd();
  const hasAppLifecycleDeps =
    deps.call === undefined
    || deps.ping !== undefined
    || deps.launchApp !== undefined
    || deps.waitForApp !== undefined;

  async function runTool<N extends ToolName, TOut = ToolOutput<N>>(
    commandName: string,
    toolName: N,
    input: unknown,
    opts?: {
      timeout?: string;
      postCheck?: (output: ToolOutput<N>) => { code: string; message: string; remediation?: string } | null;
      transform?: (output: ToolOutput<N>) => TOut;
    },
  ): Promise<CliEnvelope<TOut>> {
    try {
      const timeoutMs = parseTimeoutMs(opts?.timeout);
      const parsed = toolByName(toolName).input.safeParse(input);
      if (!parsed.success) {
        throw new CliInputError(
          z.prettifyError(parsed.error),
          "INVALID_INPUT",
          "Run with --help to inspect required arguments and option types.",
        );
      }

      const output = await executeWithTimeoutAndCancel(
        (signal) => callFn(toolName, parsed.data as ToolInput<N>, signal),
        { timeoutMs, signal: deps.signal },
      );

      const failure = opts?.postCheck?.(output) ?? null;
      if (failure) {
        return {
          ...createErrorEnvelope(
            commandName,
            "render_error",
            failure.code,
            stripAnsi(failure.message),
            stripAnsi(
              failure.remediation && failure.remediation.trim().length > 0
                ? failure.remediation
                : defaultRemediationFor(failure.code, failure.message),
            ),
          ),
          data: output as unknown as TOut,
        };
      }

      const finalData = opts?.transform ? opts.transform(output) : (output as unknown as TOut);
      return createSuccessEnvelope(commandName, finalData);
    } catch (error) {
      return toErrorEnvelope(commandName, error);
    }
  }

  return {
    async open(params) {
      try {
        const timeoutMs = parseTimeoutMs(params?.timeout);
        let launched = false;

        if (hasAppLifecycleDeps) {
          const background = params?.background ?? false;
          const running =
            background
            && (await pingFn().then(() => true, (e) => (isAppDown(e) ? false : Promise.reject(e))));
          launched = !running && (await launchAppFn(background));
          await executeWithTimeoutAndCancel(
            () => (launched ? waitForAppFn() : pingFn()),
            { timeoutMs, signal: deps.signal },
          );
        }

        if (params?.path !== undefined) {
          return runTool("open", "open", { dir: resolve(cwd, params.path) }, { timeout: params.timeout });
        }

        return createSuccessEnvelope("open", { running: true, launched });
      } catch (error) {
        return toErrorEnvelope("open", error);
      }
    },

    async context(params) {
      return runTool("context", "context", {}, { timeout: params?.timeout });
    },

    async check(params) {
      return runTool("check", "check", { id: params.id }, {
        timeout: params.timeout,
        postCheck: (output) => {
          const errorIssues = output.issues.filter((issue) => issue.severity === "error");
          if (errorIssues.length === 0) return null;
          return {
            code: "CHECK_FAILED",
            message: `Found ${errorIssues.length} error-severity issue(s) in "${params.id}".`,
            remediation: "Resolve the reported check issues before rendering.",
          };
        },
      });
    },

    async capture(params) {
      const { timeout, output, ...rest } = params;
      return runTool(
        "capture",
        "capture",
        { ...rest, ...(output !== undefined ? { output: resolve(cwd, output) } : {}) },
        { timeout },
      );
    },

    async render(params) {
      const commandName = params.commandName ?? "render";
      let parsedProps: unknown;
      let hasProps = false;

      try {
        if (params.propsFile !== undefined) {
          parsedProps = loadPropsFile(params.propsFile, cwd);
          hasProps = true;
        }
      } catch (error) {
        return toErrorEnvelope(commandName, error);
      }

      return runTool(
        commandName,
        "export",
        {
          id: params.id,
          ...(params.output !== undefined ? { path: resolve(cwd, params.output) } : {}),
          ...(params.inputProps !== undefined ? { inputProps: params.inputProps } : {}),
          ...(params.preset !== undefined ? { preset: params.preset } : {}),
          ...(params.startFrame !== undefined ? { startFrame: params.startFrame } : {}),
          ...(params.endFrame !== undefined ? { endFrame: params.endFrame } : {}),
          ...(params.noAudio !== undefined ? { noAudio: params.noAudio } : {}),
        },
        {
          timeout: params.timeout,
          transform: (result) =>
            hasProps
              ? { ...result, inputProps: parsedProps }
              : (result as ToolOutput<"export"> & { inputProps?: unknown }),
        },
      );
    },

    async history(params) {
      try {
        const limit = parseHistoryLimit(params?.limit);
        const targetDir = resolve(cwd, params?.dir ?? ".");
        if (!existsSync(targetDir)) {
          throw new CliInputError(
            `Project directory not found: ${targetDir}`,
            "DIR_NOT_FOUND",
            "Pass an existing project directory with --dir <path>.",
          );
        }

        for (const relPath of [".orbital/history.json", ".diffusion/history.json"]) {
          const candidate = join(targetDir, relPath);
          if (existsSync(candidate)) {
            let parsed: unknown;
            try {
              parsed = JSON.parse(readFileSync(candidate, "utf8"));
            } catch (err) {
              throw new CliInputError(
                `Invalid project history JSON at ${candidate}: ${err instanceof Error ? err.message : String(err)}`,
                "INVALID_HISTORY_JSON",
                "Fix or remove the malformed history.json file, then retry.",
              );
            }
            const entries = normalizeProjectHistoryEntries(parsed);
            return createSuccessEnvelope("history", {
              dir: targetDir,
              source: "project",
              total: entries.length,
              entries: entries.slice(0, limit),
            });
          }
        }

        try {
          const rawGit = execFileSync(
            "git",
            ["log", "-n", String(limit), "--format=%H%x1f%aI%x1f%an%x1f%s"],
            {
              cwd: targetDir,
              encoding: "utf8",
              stdio: ["ignore", "pipe", "ignore"],
            },
          );
          const entries: HistoryEntry[] = rawGit
            .split(/\r?\n/)
            .filter((line) => line.trim().length > 0)
            .map((line) => {
              const [id = "", timestamp = "", author = "", message = ""] = line.split("\x1f");
              return {
                id,
                timestamp,
                author,
                message: stripAnsi(message),
                source: "git" as const,
              };
            });

          return createSuccessEnvelope("history", {
            dir: targetDir,
            source: entries.length > 0 ? "git" : "empty",
            total: entries.length,
            entries,
          });
        } catch {
          return createSuccessEnvelope("history", {
            dir: targetDir,
            source: "empty",
            total: 0,
            entries: [],
          });
        }
      } catch (error) {
        return toErrorEnvelope("history", error);
      }
    },
  };
}

export { CLI_EXIT_CODES };
