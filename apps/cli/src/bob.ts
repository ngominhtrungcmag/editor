/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, rm, rmdir, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { CliCancelledError, CliInputError, CliRenderError } from "./contract";

const execFileAsync = promisify(execFile);
const macBlender = "/Applications/Blender.app/Contents/MacOS/Blender";

async function inputFile(path: string, extensions: string[], label: string): Promise<string> {
  const file = resolve(path);
  if (!extensions.includes(extname(file).toLowerCase()) || !(await stat(file).catch(() => undefined))?.isFile()) {
    throw new CliInputError(`${label} must be an existing ${extensions.join(" or ")} file: ${file}`);
  }
  return file;
}

async function requireOutput(file: string): Promise<void> {
  const output = await lstat(file).catch(() => undefined);
  if (!output?.isFile() || output.size === 0) {
    throw new CliRenderError(`The tool did not produce ${file}.`, "BOB_OUTPUT_MISSING");
  }
}

async function run(command: string, args: string[], cwd: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new CliCancelledError();
  try {
    await execFileAsync(command, args, {
      cwd, signal, shell: false, timeout: 120_000, maxBuffer: 1024 * 1024, windowsHide: true,
    });
  } catch (error) {
    if (signal?.aborted) throw new CliCancelledError();
    const failure = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string; killed?: boolean };
    if (failure.code === "ENOENT") throw new CliInputError(`Executable not found: ${command}`, "BOB_EXECUTABLE_MISSING");
    if (failure.killed) throw new CliRenderError(`${command} exceeded the two-minute limit.`, "BOB_TOOL_TIMEOUT");
    const output = [failure.stdout, failure.stderr].filter(Boolean).join("\n").trim();
    throw new CliRenderError(output.slice(-4000) || failure.message, "BOB_TOOL_FAILED");
  }
}

type BobOptions = { bobBin?: string; signal?: AbortSignal };

export async function previewBobScene(source: string, outDir: string, options: BobOptions) {
  const script = await inputFile(source, [".pipe"], "BOB script");
  const directory = resolve(outDir);
  const stem = basename(script, extname(script));
  const glb = join(directory, `${stem}.glb`);
  const preview = join(directory, `${stem}.png`);
  const bobBin = options.bobBin ?? process.env.ORBITAL_BOB_BIN;
  await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
    throw new CliInputError(`Could not create a new preview directory: ${directory} (${error.code})`, "BOB_PREVIEW_DIRECTORY");
  });
  try {
    await run(resolveExecutable(bobBin, "bob"), [
      "eval", "--strict", "--scene", "--out", glb, "--render", preview, "--preview", script,
    ], dirname(script), options.signal);
    await Promise.all([requireOutput(glb), requireOutput(preview)]);
    return { script, glb, preview };
  } catch (error) {
    await Promise.allSettled([rm(glb, { force: true }), rm(preview, { force: true })]);
    await rmdir(directory).catch(() => undefined);
    throw error;
  }
}

function resolveExecutable(path: string | undefined, fallback: string): string {
  return path ? resolve(path) : fallback;
}

export async function convertBobScene(
  input: string,
  output: string,
  options: BobOptions & { importer?: string; blenderBin?: string },
) {
  const source = await inputFile(input, [".pipe", ".glb"], "BOB scene");
  const blend = resolve(output);
  if (extname(blend).toLowerCase() !== ".blend" || await lstat(blend).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  })) {
    throw new CliInputError(`Choose a new .blend file: ${blend}`, "BOB_BLEND_OUTPUT");
  }
  if (!(await stat(dirname(blend)).catch(() => undefined))?.isDirectory()) {
    throw new CliInputError(`Create the .blend destination directory first: ${dirname(blend)}`, "BOB_BLEND_OUTPUT");
  }
  const importerPath = options.importer ?? process.env.ORBITAL_BOB_IMPORTER;
  if (!importerPath) {
    throw new CliInputError("Pass --importer or set ORBITAL_BOB_IMPORTER to the BOB checkout's tools/blender/bob_import.py.", "BOB_IMPORTER_MISSING");
  }
  const importer = await inputFile(importerPath, [".py"], "BOB Blender importer");
  const blenderBin = options.blenderBin ?? process.env.ORBITAL_BLENDER_BIN;
  const fallback = process.platform === "darwin" && existsSync(macBlender) ? macBlender : "blender";
  const bobBin = options.bobBin ?? process.env.ORBITAL_BOB_BIN;
  const args = [
    "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
    "--python", importer, "--", source, "--save", blend,
  ];
  if (bobBin && extname(source).toLowerCase() === ".pipe") args.push("--bob", resolve(bobBin));
  await run(resolveExecutable(blenderBin, fallback), args, dirname(source), options.signal);
  await requireOutput(blend);
  return { source, blend };
}
