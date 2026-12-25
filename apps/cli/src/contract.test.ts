/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  CLI_EXIT_CODES,
  CLI_SCHEMA_VERSION,
  CliCancelledError,
  CliInputError,
  CliTimeoutError,
  classifyCliError,
  createErrorEnvelope,
  createSuccessEnvelope,
  executeWithTimeoutAndCancel,
  parseTimeoutMs,
} from "./contract";
import { createCliProgram } from "./index";

describe("CLI contract helpers", () => {
  it("exposes distinct exit codes and versioned JSON envelopes", () => {
    expect(CLI_EXIT_CODES).toEqual({
      SUCCESS: 0,
      INPUT_ERROR: 2,
      RENDER_ERROR: 3,
      CANCELLED: 4,
    });

    const ok = createSuccessEnvelope("check", { issues: [] });
    expect(ok).toEqual({
      schemaVersion: CLI_SCHEMA_VERSION,
      command: "check",
      status: "ok",
      exitCode: 0,
      data: { issues: [] },
    });

    const err = createErrorEnvelope("render", "render_error", "RENDER_ERROR", "Codec failed", "Try MP4");
    expect(err).toEqual({
      schemaVersion: CLI_SCHEMA_VERSION,
      command: "render",
      status: "render_error",
      exitCode: 3,
      error: {
        code: "RENDER_ERROR",
        message: "Codec failed",
        remediation: "Try MP4",
      },
    });
  });

  it("validates --timeout values and rejects invalid inputs", () => {
    expect(parseTimeoutMs(undefined)).toBeUndefined();
    expect(parseTimeoutMs("5000")).toBe(5000);
    expect(() => parseTimeoutMs("0")).toThrow(CliInputError);
    expect(() => parseTimeoutMs("-10")).toThrow(CliInputError);
    expect(() => parseTimeoutMs("abc")).toThrow(CliInputError);
  });

  it("handles timeout and AbortSignal cancellation in executeWithTimeoutAndCancel", async () => {
    await expect(executeWithTimeoutAndCancel(async () => "done", { timeoutMs: 200 })).resolves.toBe("done");

    await expect(
      executeWithTimeoutAndCancel(
        () => new Promise(() => {}),
        { timeoutMs: 15 },
      ),
    ).rejects.toBeInstanceOf(CliTimeoutError);

    const controller = new AbortController();
    const pending = executeWithTimeoutAndCancel(
      () => new Promise(() => {}),
      { signal: controller.signal },
    );
    controller.abort("ctrl-c");
    await expect(pending).rejects.toBeInstanceOf(CliCancelledError);

    expect(classifyCliError(new CliCancelledError()).exitCode).toBe(CLI_EXIT_CODES.CANCELLED);
    expect(classifyCliError(new CliTimeoutError(50)).exitCode).toBe(CLI_EXIT_CODES.RENDER_ERROR);
    expect(classifyCliError(new CliInputError("bad")).exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
  });
});

describe("createCliProgram non-interactive check, capture, and render", () => {
  it("documents check, capture, and render with --json and --timeout in --help", () => {
    const program = createCliProgram();
    const help = program.helpInformation();
    expect(help).toContain("check");
    expect(help).toContain("capture");
    expect(help).toContain("render");

    const renderHelp = program.commands.find((c) => c.name() === "render")!.helpInformation();
    expect(renderHelp).toContain("--json");
    expect(renderHelp).toContain("--timeout");
  });

  it("runs check --json with SUCCESS when clean and RENDER_ERROR when error issues exist", async () => {
    const out: string[] = [];
    let exitCode = -1;
    const mockCall = vi.fn().mockResolvedValueOnce({
      stats: { nodes: 2, byKind: { scene: 1 }, depth: 1, duration: 3 },
      issues: [],
    });

    const program = createCliProgram({
      call: mockCall as never,
      stdout: (line) => out.push(line),
      setExitCode: (code) => { exitCode = code; },
    });

    await program.parseAsync(["node", "orbital", "check", "scene-1", "--json"], { from: "node" });
    expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(out[0]!)).toMatchObject({
      schemaVersion: 1,
      command: "check",
      status: "ok",
      exitCode: 0,
    });

    out.length = 0;
    mockCall.mockResolvedValueOnce({
      stats: { nodes: 2, byKind: { scene: 1 }, depth: 1, duration: 3 },
      issues: [{ code: "source-error", severity: "error", message: "Missing asset" }],
    });
    await program.parseAsync(["node", "orbital", "check", "scene-1", "--json"], { from: "node" });
    expect(exitCode).toBe(CLI_EXIT_CODES.RENDER_ERROR);
    expect(JSON.parse(out[0]!)).toMatchObject({
      schemaVersion: 1,
      command: "check",
      status: "render_error",
      exitCode: 3,
      error: { code: "CHECK_FAILED" },
    });
  });

  it("runs capture --json and render --json successfully", async () => {
    const out: string[] = [];
    let exitCode = -1;
    const mockCall = vi
      .fn()
      .mockResolvedValueOnce([{ timecode: "0f", path: "/tmp/0f.png" }])
      .mockResolvedValueOnce({ path: "/tmp/out.mp4" });

    const program = createCliProgram({
      call: mockCall as never,
      stdout: (line) => out.push(line),
      setExitCode: (code) => { exitCode = code; },
    });

    await program.parseAsync(["node", "orbital", "capture", "scene-1", "--json", "--timeout", "5000"], {
      from: "node",
    });
    expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(out[0]!)).toMatchObject({
      schemaVersion: 1,
      command: "capture",
      status: "ok",
      exitCode: 0,
      data: [{ timecode: "0f", path: "/tmp/0f.png" }],
    });

    await program.parseAsync(["node", "orbital", "render", "scene-1", "out.mp4", "--json"], {
      from: "node",
    });
    expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(mockCall).toHaveBeenNthCalledWith(2, "export", {
      id: "scene-1",
      path: expect.stringMatching(/out\.mp4$/),
    }, expect.any(AbortSignal));
    expect(JSON.parse(out[1]!)).toMatchObject({
      schemaVersion: 1,
      command: "render",
      status: "ok",
      exitCode: 0,
    });
  });

  it("maps invalid --timeout, runtime timeout, and AbortSignal cancellation to distinct exit codes", async () => {
    const out: string[] = [];
    let exitCode = -1;

    // 1. Invalid timeout -> INPUT_ERROR (2)
    const inputProgram = createCliProgram({
      call: vi.fn() as never,
      stdout: (line) => out.push(line),
      setExitCode: (code) => { exitCode = code; },
    });
    await inputProgram.parseAsync(["node", "orbital", "render", "scene-1", "--timeout", "abc", "--json"], {
      from: "node",
    });
    expect(exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
    expect(JSON.parse(out[0]!)).toMatchObject({
      schemaVersion: 1,
      command: "render",
      status: "input_error",
      exitCode: 2,
    });

    // 2. Timeout -> RENDER_ERROR (3)
    out.length = 0;
    const pending = vi.fn(() => new Promise(() => {}));
    const timeoutProgram = createCliProgram({
      call: pending as never,
      stdout: (line) => out.push(line),
      setExitCode: (code) => { exitCode = code; },
    });
    await timeoutProgram.parseAsync(["node", "orbital", "render", "scene-1", "--timeout", "10", "--json"], {
      from: "node",
    });
    expect(pending).toHaveBeenCalledWith("export", expect.anything(), expect.objectContaining({ aborted: true }));
    expect(exitCode).toBe(CLI_EXIT_CODES.RENDER_ERROR);
    expect(JSON.parse(out[0]!)).toMatchObject({
      schemaVersion: 1,
      command: "render",
      status: "render_error",
      exitCode: 3,
      error: { code: "TIMEOUT" },
    });

    // 3. AbortSignal cancel -> CANCELLED (4)
    out.length = 0;
    const controller = new AbortController();
    controller.abort("cancelled-by-user");
    const cancelProgram = createCliProgram({
      call: vi.fn() as never,
      stdout: (line) => out.push(line),
      setExitCode: (code) => { exitCode = code; },
      signal: controller.signal,
    });
    await cancelProgram.parseAsync(["node", "orbital", "capture", "scene-1", "--json"], {
      from: "node",
    });
    expect(exitCode).toBe(CLI_EXIT_CODES.CANCELLED);
    expect(JSON.parse(out[0]!)).toMatchObject({
      schemaVersion: 1,
      command: "capture",
      status: "cancelled",
      exitCode: 4,
      error: { code: "CANCELLED" },
    });
  });

  it("handles render --props with valid JSON and rejects missing or invalid JSON with INPUT_ERROR (2)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-cli-props-"));
    try {
      const validFile = join(dir, "props.json");
      writeFileSync(validFile, JSON.stringify({ title: "Custom", count: 5 }), "utf8");

      const invalidFile = join(dir, "bad.json");
      writeFileSync(invalidFile, "{ not valid json", "utf8");

      const missingFile = join(dir, "missing.json");

      // 1. Valid --props -> calls export with schema-valid payload & records inputProps
      const out: string[] = [];
      let exitCode = -1;
      const mockCall = vi.fn().mockResolvedValueOnce({ path: "/tmp/out.mp4" });
      const program = createCliProgram({
        call: mockCall as never,
        stdout: (line) => out.push(line),
        setExitCode: (code) => { exitCode = code; },
      });

      await program.parseAsync(
        ["node", "orbital", "render", "scene-1", "out.mp4", "--props", validFile, "--json"],
        { from: "node" },
      );
      expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(mockCall).toHaveBeenCalledTimes(1);
      expect(mockCall).toHaveBeenCalledWith("export", {
        id: "scene-1",
        path: expect.stringMatching(/out\.mp4$/),
      }, expect.any(AbortSignal));
      expect(JSON.parse(out[0]!)).toMatchObject({
        schemaVersion: 1,
        command: "render",
        status: "ok",
        exitCode: 0,
        data: {
          path: "/tmp/out.mp4",
          inputProps: { title: "Custom", count: 5 },
        },
      });

      // 2. Missing --props file -> INPUT_ERROR (2), export NOT called
      out.length = 0;
      exitCode = -1;
      const missingCall = vi.fn();
      const missingProgram = createCliProgram({
        call: missingCall as never,
        stdout: (line) => out.push(line),
        setExitCode: (code) => { exitCode = code; },
      });
      await missingProgram.parseAsync(
        ["node", "orbital", "render", "scene-1", "--props", missingFile, "--json"],
        { from: "node" },
      );
      expect(exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      expect(missingCall).not.toHaveBeenCalled();
      expect(JSON.parse(out[0]!)).toMatchObject({
        schemaVersion: 1,
        command: "render",
        status: "input_error",
        exitCode: 2,
        error: { code: "PROPS_FILE_NOT_FOUND" },
      });

      // 3. Invalid JSON --props file -> INPUT_ERROR (2), export NOT called
      out.length = 0;
      exitCode = -1;
      const invalidCall = vi.fn();
      const invalidProgram = createCliProgram({
        call: invalidCall as never,
        stdout: (line) => out.push(line),
        setExitCode: (code) => { exitCode = code; },
      });
      await invalidProgram.parseAsync(
        ["node", "orbital", "render", "scene-1", "--props", invalidFile, "--json"],
        { from: "node" },
      );
      expect(exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      expect(invalidCall).not.toHaveBeenCalled();
      expect(JSON.parse(out[0]!)).toMatchObject({
        schemaVersion: 1,
        command: "render",
        status: "input_error",
        exitCode: 2,
        error: { code: "INVALID_PROPS_JSON" },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
