import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createCliProgram } from "./index";

let workspace: string;
let script: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "orbital bob test-"));
  script = join(workspace, "test.pipe");
  writeFileSync(script, "part = box(1, 1, 1)\n");
});

afterEach(() => rmSync(workspace, { recursive: true, force: true }));

async function run(args: string[], signal?: AbortSignal) {
  const output: string[] = [];
  let exitCode = -1;
  const cli = createCliProgram({ stdout: (line) => output.push(line), setExitCode: (code) => { exitCode = code; }, signal });
  await cli.parseAsync(["blender", "bob", ...args, "--json"], { from: "user" });
  expect(output).toHaveLength(1);
  return { exitCode, body: JSON.parse(output[0]!) };
}

it("refuses to overwrite an existing Blender file", async () => {
  const blend = join(workspace, "shot.blend");
  writeFileSync(blend, "previous revision");
  const result = await run(["to-blender", script, "--out", blend]);
  expect(result).toMatchObject({ exitCode: 2, body: { command: "blender bob to-blender", error: { code: "BOB_BLEND_OUTPUT" } } });
  expect(readFileSync(blend, "utf8")).toBe("previous revision");
});

it("removes the new preview directory if BOB cannot start", async () => {
  const outDir = join(workspace, "preview");
  const result = await run(["preview", script, "--out-dir", outDir, "--bob-bin", join(workspace, "missing-bob")]);
  expect(result).toMatchObject({ exitCode: 2, body: { command: "blender bob preview", error: { code: "BOB_EXECUTABLE_MISSING" } } });
  expect(existsSync(outDir)).toBe(false);
});

it("reports cancellation and cleans up the preview directory", async () => {
  const outDir = join(workspace, "preview");
  const result = await run(["preview", script, "--out-dir", outDir, "--bob-bin", process.execPath], AbortSignal.abort());
  expect(result).toMatchObject({ exitCode: 4, body: { status: "cancelled" } });
  expect(existsSync(outDir)).toBe(false);
});
