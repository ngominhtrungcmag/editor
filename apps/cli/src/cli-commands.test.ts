/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as catalogRegression from "./catalog-regression";
import { CLI_EXIT_CODES, CLI_SCHEMA_VERSION } from "./contract";
import { DEFAULT_FRAME_TOKENS, type FrameDesignTokens } from "./design-tokens";
import { createCliProgram } from "./index";
import { PRODUCTION_LOOP_STAGES } from "./production-loop";

const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/;

async function runCli(args: string[]): Promise<{ stdout: string[]; stderr: string[]; exitCode: number }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exitCode = -1;
  const program = createCliProgram({
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
    setExitCode: (code) => {
      exitCode = code;
    },
  });
  await program.parseAsync(["node", "orbital", ...args], { from: "node" });
  return { stdout, stderr, exitCode };
}

describe("orbital registry verify & tokens validate CLI commands", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("runs `orbital registry verify --json` and passes with CliEnvelope v1 and ANSI-free output", async () => {
    const { stdout, stderr, exitCode } = await runCli(["registry", "verify", "--json"]);
    expect(stderr).toHaveLength(0);
    expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(stdout).toHaveLength(1);
    expect(stdout[0]).not.toMatch(ANSI_RE);

    const envelope = JSON.parse(stdout[0]!);
    expect(envelope).toMatchObject({
      schemaVersion: CLI_SCHEMA_VERSION,
      command: "registry verify",
      status: "ok",
      exitCode: CLI_EXIT_CODES.SUCCESS,
      data: {
        version: catalogRegression.CATALOG_REGRESSION_VERSION,
        passed: true,
      },
    });
    expect(envelope.data.entries.length).toBeGreaterThanOrEqual(5);
  });

  it("returns CLI_EXIT_CODES.RENDER_ERROR when `orbital registry verify --json` detects a mismatch", async () => {
    vi.spyOn(catalogRegression, "runCatalogVisualRegression").mockReturnValueOnce({
      version: catalogRegression.CATALOG_REGRESSION_VERSION,
      passed: false,
      threshold: catalogRegression.DEFAULT_VISUAL_THRESHOLD,
      entries: [
        {
          blockId: "lower-third-basic",
          category: "lower-third",
          frameIndex: 30,
          width: 64,
          height: 36,
          expected: { hash: "sha256:expected" },
          actual: { hash: "sha256:actual" },
          maxChannelDelta: 255,
          mismatchedPixels: 2304,
          totalPixels: 2304,
          mismatchRatio: 1,
          passed: false,
        },
      ],
    });

    const { stdout, stderr, exitCode } = await runCli(["registry", "verify", "--json"]);
    expect(stderr).toHaveLength(0);
    expect(exitCode).toBe(CLI_EXIT_CODES.RENDER_ERROR);
    expect(stdout).toHaveLength(1);
    expect(stdout[0]).not.toMatch(ANSI_RE);

    const envelope = JSON.parse(stdout[0]!);
    expect(envelope).toMatchObject({
      schemaVersion: CLI_SCHEMA_VERSION,
      command: "registry verify",
      status: "render_error",
      exitCode: CLI_EXIT_CODES.RENDER_ERROR,
      error: {
        code: "CATALOG_REGRESSION_FAILED",
      },
      data: {
        passed: false,
      },
    });
  });

  it("runs `orbital tokens validate --json` against DEFAULT_FRAME_TOKENS when file is omitted", async () => {
    const { stdout, stderr, exitCode } = await runCli(["tokens", "validate", "--json"]);
    expect(stderr).toHaveLength(0);
    expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(stdout).toHaveLength(1);
    expect(stdout[0]).not.toMatch(ANSI_RE);

    const envelope = JSON.parse(stdout[0]!);
    expect(envelope).toMatchObject({
      schemaVersion: CLI_SCHEMA_VERSION,
      command: "tokens validate",
      status: "ok",
      exitCode: CLI_EXIT_CODES.SUCCESS,
      data: {
        source: "default",
        ok: true,
        issues: [],
      },
    });
  });

  it("validates a valid tokens JSON file with exitCode 0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-tokens-valid-"));
    try {
      const filePath = join(dir, "tokens.json");
      writeFileSync(filePath, JSON.stringify(DEFAULT_FRAME_TOKENS, null, 2), "utf8");

      const { stdout, stderr, exitCode } = await runCli(["tokens", "validate", filePath, "--json"]);
      expect(stderr).toHaveLength(0);
      expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(stdout[0]).not.toMatch(ANSI_RE);

      const envelope = JSON.parse(stdout[0]!);
      expect(envelope).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "tokens validate",
        status: "ok",
        exitCode: CLI_EXIT_CODES.SUCCESS,
        data: {
          ok: true,
          issues: [],
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns CLI_EXIT_CODES.INPUT_ERROR for missing, invalid JSON, or malformed tokens files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-tokens-input-"));
    try {
      const missingPath = join(dir, "does-not-exist.json");
      const missingRes = await runCli(["tokens", "validate", missingPath, "--json"]);
      expect(missingRes.exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      expect(missingRes.stdout[0]).not.toMatch(ANSI_RE);
      expect(JSON.parse(missingRes.stdout[0]!)).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "tokens validate",
        status: "input_error",
        exitCode: CLI_EXIT_CODES.INPUT_ERROR,
        error: { code: "TOKENS_FILE_NOT_FOUND" },
      });

      const invalidJsonPath = join(dir, "bad.json");
      writeFileSync(invalidJsonPath, "{not valid json", "utf8");
      const invalidJsonRes = await runCli(["tokens", "validate", invalidJsonPath, "--json"]);
      expect(invalidJsonRes.exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      expect(invalidJsonRes.stdout[0]).not.toMatch(ANSI_RE);
      expect(JSON.parse(invalidJsonRes.stdout[0]!)).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "tokens validate",
        status: "input_error",
        exitCode: CLI_EXIT_CODES.INPUT_ERROR,
        error: { code: "INVALID_TOKENS_JSON" },
      });

      const badShapePath = join(dir, "empty.json");
      writeFileSync(badShapePath, "{}", "utf8");
      const badShapeRes = await runCli(["tokens", "validate", badShapePath, "--json"]);
      expect(badShapeRes.exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      expect(badShapeRes.stdout[0]).not.toMatch(ANSI_RE);
      expect(JSON.parse(badShapeRes.stdout[0]!)).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "tokens validate",
        status: "input_error",
        exitCode: CLI_EXIT_CODES.INPUT_ERROR,
        error: { code: "INVALID_TOKENS_SHAPE" },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns CLI_EXIT_CODES.RENDER_ERROR when token violations exist", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-tokens-fail-"));
    try {
      const badTokens: FrameDesignTokens = structuredClone(DEFAULT_FRAME_TOKENS);
      badTokens.colors.primaryText = "#1E293B";
      badTokens.motion.frameDrivenOnly = false;
      const filePath = join(dir, "invalid-tokens.json");
      writeFileSync(filePath, JSON.stringify(badTokens, null, 2), "utf8");

      const { stdout, stderr, exitCode } = await runCli(["tokens", "validate", filePath, "--json"]);
      expect(stderr).toHaveLength(0);
      expect(exitCode).toBe(CLI_EXIT_CODES.RENDER_ERROR);
      expect(stdout).toHaveLength(1);
      expect(stdout[0]).not.toMatch(ANSI_RE);

      const envelope = JSON.parse(stdout[0]!);
      expect(envelope).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "tokens validate",
        status: "render_error",
        exitCode: CLI_EXIT_CODES.RENDER_ERROR,
        error: {
          code: "DESIGN_TOKEN_VIOLATION",
        },
        data: {
          ok: false,
        },
      });
      expect(envelope.data.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: "INSUFFICIENT_CONTRAST" }),
          expect.objectContaining({ code: "INVALID_MOTION_RULES" }),
        ]),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("orbital context --dir & orbital loop CLI commands", () => {
  it("runs `orbital context --dir <fixture> --json` offline and returns ProjectContextSnapshot in CliEnvelope v1", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-cli-context-"));
    try {
      writeFileSync(join(dir, "index.tsx"), "export default function Scene() { return null; }\n", "utf8");
      writeFileSync(join(dir, "assets.yml"), "version: 1\nassets: []\n", "utf8");
      writeFileSync(join(dir, "FRAME.md"), "# Brand Frame\n", "utf8");
      writeFileSync(join(dir, "composition.json"), JSON.stringify({ id: "Hero", fps: 30 }), "utf8");
      mkdirSync(join(dir, ".orbital"));
      writeFileSync(join(dir, ".orbital", "history.json"), JSON.stringify([{ id: "r1" }]), "utf8");

      const { stdout, stderr, exitCode } = await runCli(["context", "--dir", dir, "--json"]);
      expect(stderr).toHaveLength(0);
      expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(stdout).toHaveLength(1);
      expect(stdout[0]).not.toMatch(ANSI_RE);

      const envelope = JSON.parse(stdout[0]!);
      expect(envelope).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "context",
        status: "ok",
        exitCode: CLI_EXIT_CODES.SUCCESS,
        data: {
          version: 1,
          entryFile: "index.tsx",
          source: "export default function Scene() { return null; }\n",
          composition: { id: "Hero", fps: 30 },
          assets: "version: 1\nassets: []\n",
          frameMd: "# Brand Frame\n",
          revision: 1,
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns CLI_EXIT_CODES.INPUT_ERROR (exitCode 2) when `orbital context --dir` points to a missing directory", async () => {
    const missingDir = join(tmpdir(), "orbital-missing-dir-999999");
    const { stdout, stderr, exitCode } = await runCli(["context", "--dir", missingDir, "--json"]);
    expect(stderr).toHaveLength(0);
    expect(exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
    expect(exitCode).toBe(2);
    expect(stdout).toHaveLength(1);
    expect(stdout[0]).not.toMatch(ANSI_RE);

    const envelope = JSON.parse(stdout[0]!);
    expect(envelope).toMatchObject({
      schemaVersion: CLI_SCHEMA_VERSION,
      command: "context",
      status: "input_error",
      exitCode: CLI_EXIT_CODES.INPUT_ERROR,
      error: {
        code: "PROJECT_DIR_NOT_FOUND",
      },
    });
  });

  it("runs `orbital loop <fixture> --json` in preflight mode and never claims succeeded without capture+inspect+render evidence", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-cli-loop-"));
    try {
      writeFileSync(join(dir, "index.tsx"), "export default function Scene() { return null; }\n", "utf8");
      writeFileSync(join(dir, "composition.json"), JSON.stringify({ id: "Demo", fps: 30 }), "utf8");
      writeFileSync(join(dir, "FRAME.md"), "# Frame\n", "utf8");

      const { stdout, stderr, exitCode } = await runCli(["loop", dir, "--json"]);
      expect(stderr).toHaveLength(0);
      expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(stdout).toHaveLength(1);
      expect(stdout[0]).not.toMatch(ANSI_RE);

      const envelope = JSON.parse(stdout[0]!);
      expect(envelope).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "loop",
        status: "ok",
        exitCode: CLI_EXIT_CODES.SUCCESS,
        data: {
          stages: [...PRODUCTION_LOOP_STAGES],
          readiness: {
            hasEntryFile: true,
            hasComposition: true,
            hasAssets: false,
            hasFrameMd: true,
            preflightCheckPassed: true,
          },
          context: {
            version: 1,
            entryFile: "index.tsx",
          },
          summary: {
            version: 1,
            status: "incomplete",
            changedFiles: [],
            outputs: [],
          },
        },
      });
      expect(envelope.data.summary.status).not.toBe("succeeded");
      expect(envelope.data.summary.completedStages).toContain("check");
      expect(envelope.data.summary.completedStages).not.toContain("render");
      expect(envelope.data.summary.unresolvedErrors.some((e: string) => e.includes("render"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
