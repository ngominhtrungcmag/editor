/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLI_EXIT_CODES, CLI_SCHEMA_VERSION } from "./contract";
import { createCliProgram } from "./index";
import { REGISTRY_SCHEMA_VERSION, addRegistryBlock, searchRegistry } from "./registry";

describe("source-editable registry (S7-01)", () => {
  it("searches blocks with deterministic ordering, stable metadata, and category/query filtering", async () => {
    const all = searchRegistry();
    expect(all.map((b) => b.id)).toEqual([
      "captions-karaoke",
      "chart-bar-animated",
      "lower-third-basic",
      "title-card-basic",
      "transition-wipe",
    ]);
    for (const block of all) {
      expect(block.version).toBe("1.0.0");
      expect(block.files.length).toBeGreaterThan(0);
      expect(block.tags.length).toBeGreaterThan(0);
      expect(block.defaultProps).toBeTypeOf("object");
    }

    expect(searchRegistry(undefined, { category: "title-card" }).map((b) => b.id)).toEqual([
      "title-card-basic",
    ]);
    expect(searchRegistry("speaker").map((b) => b.id)).toEqual(["lower-third-basic"]);

    const out: string[] = [];
    let exitCode = -1;
    const program = createCliProgram({
      stdout: (line) => out.push(line),
      setExitCode: (code) => { exitCode = code; },
    });

    await program.parseAsync(
      ["node", "orbital", "registry", "search", "lower", "--category", "lower-third", "--json"],
      { from: "node" },
    );
    expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(out[0]!)).toMatchObject({
      schemaVersion: CLI_SCHEMA_VERSION,
      command: "registry search",
      status: "ok",
      exitCode: 0,
      data: {
        schemaVersion: REGISTRY_SCHEMA_VERSION,
        blocks: [
          {
            id: "lower-third-basic",
            category: "lower-third",
            version: "1.0.0",
            files: ["lower-third-basic.tsx", "lower-third-basic.preview.tsx"],
          },
        ],
      },
    });
  });

  it("copies standalone block source files with zero registry dependencies and protects against accidental overwrite", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-registry-"));
    try {
      const out: string[] = [];
      let exitCode = -1;
      const program = createCliProgram({
        stdout: (line) => out.push(line),
        setExitCode: (code) => { exitCode = code; },
      });

      await program.parseAsync(
        ["node", "orbital", "registry", "add", "lower-third-basic", "--dir", dir, "--json"],
        { from: "node" },
      );
      expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);

      const addEnv = JSON.parse(out[0]!);
      expect(addEnv).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "registry add",
        status: "ok",
        exitCode: 0,
        data: {
          blockId: "lower-third-basic",
          version: "1.0.0",
          standalone: true,
        },
      });

      const copiedPath = join(dir, "src", "blocks", "lower-third-basic.tsx");
      expect(existsSync(copiedPath)).toBe(true);
      const copiedSource = readFileSync(copiedPath, "utf8");
      expect(copiedSource).toContain("solid-js");
      expect(copiedSource).toContain("@orbital/jsx");
      expect(copiedSource).not.toMatch(/registry/i);

      // Local edit should be protected when --overwrite is omitted
      writeFileSync(copiedPath, `${copiedSource}\n// custom user edit\n`, "utf8");
      out.length = 0;
      await program.parseAsync(
        ["node", "orbital", "registry", "add", "lower-third-basic", "--dir", dir, "--json"],
        { from: "node" },
      );
      expect(exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      const conflictEnv = JSON.parse(out[0]!);
      expect(conflictEnv).toMatchObject({
        schemaVersion: CLI_SCHEMA_VERSION,
        command: "registry add",
        status: "input_error",
        exitCode: 2,
        error: { code: "REGISTRY_FILE_EXISTS" },
      });
      expect(conflictEnv.error.remediation.length).toBeGreaterThan(0);
      expect(readFileSync(copiedPath, "utf8")).toContain("// custom user edit");

      // --overwrite replaces file cleanly
      out.length = 0;
      await program.parseAsync(
        ["node", "orbital", "registry", "add", "lower-third-basic", "--dir", dir, "--overwrite", "--json"],
        { from: "node" },
      );
      expect(exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(readFileSync(copiedPath, "utf8")).not.toContain("// custom user edit");

      // Unknown blockId returns INPUT_ERROR (2)
      out.length = 0;
      await program.parseAsync(
        ["node", "orbital", "registry", "add", "non-existent-block", "--dir", dir, "--json"],
        { from: "node" },
      );
      expect(exitCode).toBe(CLI_EXIT_CODES.INPUT_ERROR);
      expect(JSON.parse(out[0]!)).toMatchObject({
        status: "input_error",
        exitCode: 2,
        error: { code: "REGISTRY_BLOCK_NOT_FOUND" },
      });

      // Direct addRegistryBlock with custom targetDir
      const custom = await addRegistryBlock("title-card-basic", dir, { targetDir: "custom/ui" });
      expect(custom.standalone).toBe(true);
      expect(existsSync(join(dir, "custom", "ui", "title-card-basic.tsx"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
