/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CLI_EXIT_CODES, CLI_SCHEMA_VERSION } from "./contract";
import { createCliProgram } from "./index";
import { createOrbitalService, serializePlainJson, stripAnsi } from "./service";

describe("orbital CLI & shared service (S6-01)", () => {
  it("sends a relative .orbital path to the editor and reports the resolved project folder", async () => {
    const cwd = tmpdir();
    const dir = join(cwd, "My Film");
    const call = vi.fn(async () => ({ id: "project-id", name: "My Film", dir }));
    const service = createOrbitalService({ call: call as never, cwd });
    const opened = await service.open({ path: "My Film/My Film.orbital" });
    expect(call.mock.calls[0]).toMatchObject(["open", { dir: join(dir, "My Film.orbital") }, expect.anything()]);
    expect(opened).toMatchObject({ status: "ok", data: { id: "project-id", dir } });
  });

  it("exposes program name orbital and all 6 core commands in --help", () => {
    const program = createCliProgram();
    expect(program.name()).toBe("orbital");

    const help = program.helpInformation();
    for (const cmd of ["open", "context", "check", "capture", "render", "history"]) {
      expect(help).toContain(cmd);
    }
  });

  it("executes open, context, check, capture, render, and history via createOrbitalService with CliEnvelope v1", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-service-"));
    try {
      mkdirSync(join(dir, ".orbital"));
      writeFileSync(
        join(dir, ".orbital", "history.json"),
        JSON.stringify([
          { id: "rev-2", timestamp: "2026-12-20T01:00:00Z", author: "agent", message: "Update title" },
          { id: "rev-1", timestamp: "2026-12-20T00:00:00Z", author: "user", message: "Init project" },
        ]),
        "utf8",
      );

      const mockCall = vi.fn(async (toolName: string) => {
        if (toolName === "open") return { id: "proj-1", name: "Demo", dir };
        if (toolName === "context") return { project: { id: "proj-1" }, scenes: [] };
        if (toolName === "check") return { stats: { nodes: 1 }, issues: [] };
        if (toolName === "capture") return [{ timecode: "0f", path: "/tmp/0f.png" }];
        if (toolName === "export") return { path: "/tmp/out.mp4" };
        throw new Error(`Unexpected tool ${toolName}`);
      });

      const service = createOrbitalService({ call: mockCall as never, cwd: dir });

      const openEnv = await service.open({ path: dir });
      expect(openEnv).toMatchObject({ schemaVersion: CLI_SCHEMA_VERSION, command: "open", status: "ok", exitCode: 0 });

      const ctxEnv = await service.context();
      expect(ctxEnv).toMatchObject({ schemaVersion: CLI_SCHEMA_VERSION, command: "context", status: "ok", exitCode: 0 });

      const checkEnv = await service.check({ id: "scene-1" });
      expect(checkEnv).toMatchObject({ schemaVersion: CLI_SCHEMA_VERSION, command: "check", status: "ok", exitCode: 0 });

      const captureEnv = await service.capture({ id: "scene-1" });
      expect(captureEnv).toMatchObject({ schemaVersion: CLI_SCHEMA_VERSION, command: "capture", status: "ok", exitCode: 0 });

      const renderEnv = await service.render({ id: "scene-1", output: "out.mp4" });
      expect(renderEnv).toMatchObject({ schemaVersion: CLI_SCHEMA_VERSION, command: "render", status: "ok", exitCode: 0 });

      const historyEnv = await service.history({ dir, limit: 1 });
      expect(historyEnv).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "history",
        status: "ok",
        exitCode: 0,
        data: {
          source: "project",
          total: 2,
          entries: [{ id: "rev-2", message: "Update title", source: "project" }],
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("produces terminal-independent plain JSON without ANSI codes and includes actionable error.remediation", async () => {
    const out: string[] = [];
    let exitCode = -1;
    const ansiError = new Error("\x1b[31mCodec failed\x1b[0m");
    const mockCall = vi.fn().mockRejectedValueOnce(ansiError);

    const program = createCliProgram({
      call: mockCall as never,
      stdout: (line) => out.push(line),
      setExitCode: (code) => { exitCode = code; },
    });

    await program.parseAsync(["node", "orbital", "render", "scene-1", "--json"], { from: "node" });
    expect(exitCode).toBe(CLI_EXIT_CODES.RENDER_ERROR);
    expect(out[0]).not.toMatch(/\x1b\[/);

    const envelope = JSON.parse(out[0]!);
    expect(envelope).toMatchObject({
      schemaVersion: 1,
      command: "render",
      status: "render_error",
      exitCode: 3,
      error: {
        code: "RENDER_ERROR",
        message: "Codec failed",
      },
    });
    expect(typeof envelope.error.remediation).toBe("string");
    expect(envelope.error.remediation.trim().length).toBeGreaterThan(0);

    expect(stripAnsi("\x1b[32mok\x1b[0m")).toBe("ok");
    expect(serializePlainJson({ msg: "\x1b[33mwarn\x1b[0m" })).toBe('{"msg":"warn"}');
  });

  it("routes orbital history CLI command and reports non-empty remediation on invalid --dir or --limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-cli-hist-"));
    try {
      const out: string[] = [];
      let exitCode = -1;
      const program = createCliProgram({
        stdout: (line) => out.push(line),
        setExitCode: (code) => { exitCode = code; },
      });

      await program.parseAsync(["node", "orbital", "history", "--dir", dir, "--json"], { from: "node" });
      expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(JSON.parse(out[0]!)).toMatchObject({
        schemaVersion: 1,
        command: "history",
        status: "ok",
        exitCode: 0,
        data: { source: "empty", total: 0, entries: [] },
      });

      out.length = 0;
      await program.parseAsync(["node", "orbital", "history", "--limit", "0", "--json"], { from: "node" });
      expect(exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      const badLimit = JSON.parse(out[0]!);
      expect(badLimit.error.code).toBe("INVALID_LIMIT");
      expect(badLimit.error.remediation.length).toBeGreaterThan(0);

      out.length = 0;
      await program.parseAsync(
        ["node", "orbital", "history", "--dir", join(dir, "missing"), "--json"],
        { from: "node" },
      );
      expect(exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      const missingDir = JSON.parse(out[0]!);
      expect(missingDir.error.code).toBe("DIR_NOT_FOUND");
      expect(missingDir.error.remediation.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
