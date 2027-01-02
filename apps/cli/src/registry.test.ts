/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLI_EXIT_CODES, CLI_SCHEMA_VERSION } from "./contract";
import { createCliProgram } from "./index";
import { addRegistryBlock, resolveRegistryBlocksDir, searchRegistry } from "./registry";

async function runCli(args: string[]): Promise<{ stdout: string[]; stderr: string[]; exitCode: number }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exitCode = -1;
  const program = createCliProgram({
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
    setExitCode: (code) => { exitCode = code; },
  });
  await program.parseAsync(["node", "orbital", ...args], { from: "node" });
  return { stdout, stderr, exitCode };
}

describe("source-backed motion graphics registry", () => {
  it("searches the documented blocks and reads their source files", () => {
    const all = searchRegistry();
    expect(all.map((block) => block.id)).toEqual([
      "bar-chart",
      "count-up",
      "kinetic-title",
      "logo-sting",
      "vector-art",
    ]);
    for (const block of all) {
      expect(block.version).toBe("1.0.0");
      expect(block.files).toContain(`${block.id}.tsx`);
      expect(block.files).toContain(`${block.id}.demo.tsx`);
      expect(block.defaultProps).toBeTypeOf("object");
    }
    expect(searchRegistry("gradient").map((block) => block.id)).toEqual(["vector-art"]);
    expect(searchRegistry("number").map((block) => block.id)).toEqual(["count-up"]);
    expect(searchRegistry(undefined, { category: "chart" }).map((block) => block.id)).toEqual(["bar-chart"]);
  });

  it("copies editable source, puts assets at the project root, and protects user edits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-registry-"));
    try {
      const result = await addRegistryBlock("kinetic-title", dir);
      expect(result).toMatchObject({ blockId: "kinetic-title", version: "1.0.0", standalone: true });
      expect(result.copiedFiles).toHaveLength(3);
      const copiedPath = join(dir, "src", "blocks", "kinetic-title.tsx");
      expect(existsSync(copiedPath)).toBe(true);
      const copiedSource = readFileSync(copiedPath, "utf8");
      expect(copiedSource).toContain("@diffusionstudio/jsx");
      expect(copiedSource).not.toMatch(/registry/i);

      writeFileSync(copiedPath, `${copiedSource}\n// custom user edit\n`, "utf8");
      await expect(addRegistryBlock("kinetic-title", dir)).rejects.toMatchObject({
        code: "REGISTRY_FILE_EXISTS",
      });
      expect(readFileSync(copiedPath, "utf8")).toContain("// custom user edit");
      await addRegistryBlock("kinetic-title", dir, { overwrite: true });
      expect(readFileSync(copiedPath, "utf8")).not.toContain("// custom user edit");
      const logoResult = await addRegistryBlock("logo-sting", dir, { overwrite: true });
      expect(logoResult.copiedFiles.some((file) => file.endsWith("/assets/logo-sting-mark.svg"))).toBe(true);
      expect(existsSync(join(dir, "assets", "logo-sting-mark.svg"))).toBe(true);
      await expect(addRegistryBlock("missing", dir)).rejects.toMatchObject({
        code: "REGISTRY_BLOCK_NOT_FOUND",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps registry search and add results in CLI envelopes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-registry-cli-"));
    try {
      const search = await runCli(["registry", "search", "title", "--json"]);
      expect(search.stderr).toHaveLength(0);
      expect(search.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(JSON.parse(search.stdout[0]!)).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "registry search",
        status: "ok",
        data: { schemaVersion: 1, blocks: [{ id: "kinetic-title" }] },
      });

      const add = await runCli(["registry", "add", "count-up", "--dir", dir, "--json"]);
      expect(add.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(JSON.parse(add.stdout[0]!)).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "registry add",
        status: "ok",
        data: { blockId: "count-up", standalone: true },
      });

      const countPath = join(dir, "src", "blocks", "count-up.tsx");
      writeFileSync(countPath, `${readFileSync(countPath, "utf8")}\n// local edit\n`, "utf8");
      const conflict = await runCli(["registry", "add", "count-up", "--dir", dir, "--json"]);
      expect(conflict.exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      expect(JSON.parse(conflict.stdout[0]!)).toMatchObject({
        command: "registry add",
        status: "input_error",
        error: { code: "REGISTRY_FILE_EXISTS" },
      });

      const overwrite = await runCli(["registry", "add", "count-up", "--dir", dir, "--overwrite", "--json"]);
      expect(overwrite.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);

      const unknown = await runCli(["registry", "add", "missing", "--dir", dir, "--json"]);
      expect(unknown.exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      expect(JSON.parse(unknown.stdout[0]!)).toMatchObject({
        command: "registry add",
        status: "input_error",
        error: { code: "REGISTRY_BLOCK_NOT_FOUND" },
      });

      const custom = await runCli(["registry", "add", "bar-chart", "--dir", dir, "--target", "custom/ui", "--json"]);
      expect(custom.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(existsSync(join(dir, "custom", "ui", "bar-chart.tsx"))).toBe(true);

      const outside = await runCli(["registry", "add", "logo-sting", "--dir", dir, "--target", "../outside", "--json"]);
      expect(outside.exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      expect(JSON.parse(outside.stdout[0]!)).toMatchObject({
        command: "registry add",
        status: "input_error",
        error: { code: "INVALID_TARGET_PATH" },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("installs all blocks together and protects an edited shared helper", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-registry-all-"));
    try {
      const first = await addRegistryBlock("kinetic-title", dir);
      expect(first.standalone).toBe(true);
      const second = await addRegistryBlock("count-up", dir);
      expect(second.standalone).toBe(true);
      expect(second.copiedFiles.some((file) => file.endsWith("/motion-math.ts"))).toBe(false);
      for (const blockId of ["bar-chart", "logo-sting", "vector-art"]) {
        const result = await addRegistryBlock(blockId, dir);
        expect(result.standalone).toBe(true);
      }
      expect(existsSync(join(dir, "src", "blocks", "motion-math.ts"))).toBe(true);
      expect(existsSync(join(dir, "assets", "logo-sting-mark.svg"))).toBe(true);

      const helperPath = join(dir, "src", "blocks", "motion-math.ts");
      const helperSource = readFileSync(helperPath, "utf8");
      writeFileSync(helperPath, `${helperSource}\n// local edit\n`, "utf8");
      await expect(addRegistryBlock("bar-chart", dir)).rejects.toMatchObject({
        code: "REGISTRY_FILE_EXISTS",
      });
      expect(readFileSync(helperPath, "utf8")).toContain("// local edit");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns a clear CLI input error when the source directory is unavailable", async () => {
    const missing = mkdtempSync(join(tmpdir(), "orbital-registry-missing-"));
    try {
      expect(() => resolveRegistryBlocksDir(join(missing, "docs", "blocks"))).toThrow(
        expect.objectContaining({ code: "REGISTRY_DOCS_NOT_FOUND" }),
      );
    } finally {
      rmSync(missing, { recursive: true, force: true });
    }
  });
});
