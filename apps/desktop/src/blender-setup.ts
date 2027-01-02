import { execFile } from "node:child_process";
import fs, { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, win32 } from "node:path";

import type { BlenderCheck } from "./main-channels";

export const BLENDER_SKILL_REPOSITORY = "https://github.com/Hash-7777/Opus-5.6_blender_motion_graphics_skill.git";

type Runner = (command: string, args: string[], cwd?: string) => Promise<string>;

function executable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function windowsBlender(programFiles: string | undefined): string | undefined {
  if (!programFiles || !/^[a-z]:[\\/]/i.test(programFiles) || programFiles.includes(";")) return;
  const root = win32.join(programFiles, "Blender Foundation");
  try {
    return fs.readdirSync(root)
      .filter((name) => /^Blender \d+\.\d+(?:\.\d+)?$/i.test(name))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
      .map((name) => win32.join(root, name))
      .find((dir) => executable(win32.join(dir, "blender.exe")));
  } catch {
    return undefined; // Missing or inaccessible installation directory.
  }
}

/** GUI launches may omit Blender and Homebrew's ffmpeg. Keep user tools first. */
export function blenderEnv(env: NodeJS.ProcessEnv = process.env, platform = process.platform): NodeJS.ProcessEnv {
  if (platform === "darwin") {
    const bundle = "/Applications/Blender.app/Contents/MacOS";
    const paths = [env.PATH, "/opt/homebrew/bin", "/usr/local/bin"];
    if (executable(`${bundle}/blender`)) paths.push(bundle);
    return { ...env, PATH: paths.filter(Boolean).join(":") };
  }
  if (platform === "win32") {
    const dir = windowsBlender(env.ProgramFiles ?? env.PROGRAMFILES);
    if (!dir) return env;
    // Node forwards only one spelling of case-insensitive Windows environment keys.
    const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    return { ...env, [key]: [env[key], dir].filter(Boolean).join(";") };
  }
  return env;
}

function runFile(command: string, args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env: blenderEnv(), shell: false, timeout: 10 * 60 * 1000, maxBuffer: 512 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = (stderr || stdout || error.message).trim();
        reject(Object.assign(new Error(`${command} failed: ${detail}`), { stdout }));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

export function blenderSetupCommands(python = process.platform === "win32" ? "python" : "python3") {
  return {
    clone: ["clone", "--depth", "1", BLENDER_SKILL_REPOSITORY],
    dependencies: ["-m", "pip", "install", "--user", "numpy", "scipy", "pillow"],
    python,
  } as const;
}

const hasSkill = (dir: string) => existsSync(join(dir, "SKILL.md"));

export async function installBlenderSkill(skillDir: string, runner: Runner = runFile): Promise<void> {
  if (hasSkill(skillDir)) return;
  await mkdir(join(skillDir, ".."), { recursive: true });
  await rm(skillDir, { recursive: true, force: true });
  await runner("git", [...blenderSetupCommands().clone, skillDir]);
}

export async function installBlenderPackages(runner: Runner = runFile): Promise<void> {
  const commands = blenderSetupCommands();
  await runner(commands.python, [...commands.dependencies]);
}

/** What this machine still needs. Looks only; installs nothing. */
export async function checkBlender(candidates: (string | undefined)[], runner: Runner = runFile): Promise<BlenderCheck> {
  const skillDir = candidates.find((dir) => dir && hasSkill(dir));
  if (!skillDir) return { skillDir: null, ready: false, checks: [] };
  const args = [join(skillDir, "scripts", "doctor.py"), "--json"];
  // The script exits 1 when something is missing, with the same report on stdout.
  const report = await runner(blenderSetupCommands().python, args).catch((error: Error & { stdout?: string }) => {
    if (error.stdout?.trim().startsWith("{")) return error.stdout;
    throw error;
  });
  const { ready, checks } = JSON.parse(report) as Pick<BlenderCheck, "ready" | "checks">;
  return { skillDir, ready, checks };
}
