import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type { BlenderCheck } from "./main-channels";

export const BLENDER_SKILL_REPOSITORY = "https://github.com/Hash-7777/Opus-5.6_blender_motion_graphics_skill.git";

type Runner = (command: string, args: string[], cwd?: string) => Promise<string>;

/** An app opened from the Finder gets the system PATH only, without Homebrew's ffmpeg. */
export function blenderEnv(env: NodeJS.ProcessEnv = process.env, platform = process.platform): NodeJS.ProcessEnv {
  if (platform !== "darwin") return env;
  return { ...env, PATH: [env.PATH, "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(":") };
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
