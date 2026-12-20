/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLI_EXIT_CODES } from "./contract";
import { createCliProgram } from "./index";
import { loadBatchManifest, readBatchProps } from "./batch";

describe("headless dapi batch production", () => {
  it("resolves a manifest and its project/output paths relative to the manifest", () => {
    const root = mkdtempSync(join(tmpdir(), "orbital-batch-manifest-"));
    try {
      mkdirSync(join(root, "project"));
      writeFileSync(
        join(root, "batch.json"),
        JSON.stringify({
          project: "project",
          jobs: [{ id: "scene", output: "exports/one.mp4", props: { title: "One" } }],
        }),
        "utf8",
      );
      const loaded = loadBatchManifest(join(root, "batch.json"));
      expect(loaded.manifest.project).toBe(join(root, "project"));
      expect(loaded.manifest.jobs[0]).toMatchObject({
        id: "scene",
        output: join(root, "exports/one.mp4"),
        props: { title: "One" },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects ambiguous props and reports missing props files", () => {
    const root = mkdtempSync(join(tmpdir(), "orbital-batch-input-"));
    try {
      mkdirSync(join(root, "project"));
      const manifest = join(root, "batch.json");
      writeFileSync(
        manifest,
        JSON.stringify({
          project: "project",
          jobs: [{ id: "scene", output: "one.mp4", props: {}, propsFile: "props.json" }],
        }),
        "utf8",
      );
      expect(() => loadBatchManifest(manifest)).toThrow(/either propsFile or props/);
      expect(() => readBatchProps(join(root, "missing.json"))).toThrow(/not found/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("opens the project hidden and renders jobs sequentially, continuing on failure when requested", async () => {
    const root = mkdtempSync(join(tmpdir(), "orbital-batch-cli-"));
    try {
      mkdirSync(join(root, "project"));
      writeFileSync(
        join(root, "batch.json"),
        JSON.stringify({
          project: "project",
          jobs: [
            { id: "first", output: "first.mp4", props: { index: 1 } },
            { id: "broken", output: "broken.mp4" },
            { id: "last", output: "last.mp4", props: { index: 3 } },
          ],
        }),
        "utf8",
      );
      const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
      const output: string[] = [];
      let exitCode = -1;
      const program = createCliProgram({
        call: (async (name: string, input: unknown) => {
          calls.push({ name, input: input as Record<string, unknown> });
          if (name === "open") return { id: "project", name: "Project", dir: join(root, "project") };
          if ((input as { id?: string }).id === "broken") throw new Error("broken render");
          return { path: (input as { path: string }).path, width: 1920, height: 1080, duration: 1, size: 10, config: {} };
        }) as never,
        stdout: (line) => output.push(line),
        setExitCode: (code) => { exitCode = code; },
      });

      await program.parseAsync(
        ["node", "dapi", "batch", join(root, "batch.json"), "--continue-on-error", "--json"],
        { from: "node" },
      );

      expect(exitCode).toBe(CLI_EXIT_CODES.RENDER_ERROR);
      expect(calls.map((call) => call.name)).toEqual(["open", "export", "export", "export"]);
      expect(calls[1]?.input.inputProps).toEqual({ index: 1 });
      expect(calls[3]?.input.inputProps).toEqual({ index: 3 });
      expect(JSON.parse(output[0]!)).toMatchObject({
        command: "batch",
        status: "render_error",
        data: { total: 3, attempted: 3, succeeded: 2, failed: 1 },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
