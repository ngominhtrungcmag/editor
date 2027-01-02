import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export type BlenderMotionAction = "doctor" | "create" | "render" | "join";
export type BlenderMotionQuality = "glance" | "small" | "full";

export type BlenderMotionCommand = {
  command: string;
  args: string[];
  cwd: string;
};

export type ImportedBlenderRender = { path: string; src: string };

const FILM_NAME = /^[\w.-]+$/;
const QUALITIES = new Set<BlenderMotionQuality>(["glance", "small", "full"]);

export function resolveBlenderMotionSkillDir(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const candidate = explicit?.trim() || env.ORBITAL_BLENDER_SKILL?.trim();
  if (!candidate) {
    throw new Error(
      "Blender Motion Graphics skill not configured. Pass --skill-dir or set ORBITAL_BLENDER_SKILL.",
    );
  }
  const skillDir = resolve(candidate);
  if (!existsSync(join(skillDir, "SKILL.md"))) {
    throw new Error(`Invalid Blender Motion Graphics skill directory: ${skillDir}`);
  }
  return skillDir;
}

export function buildBlenderMotionArgs(
  action: BlenderMotionAction,
  skillDir: string,
  targetDir: string,
  quality?: string,
  filmName?: string,
  python = process.platform === "win32" ? "python" : "python3",
): BlenderMotionCommand {
  const skill = resolve(skillDir);
  const target = resolve(targetDir);

  if (action === "doctor") {
    return { command: python, args: [join(skill, "scripts", "doctor.py")], cwd: skill };
  }

  if (action === "create") {
    if (!filmName || !FILM_NAME.test(filmName)) {
      throw new Error("Invalid film name: use only letters, digits, underscore, dot, and dash.");
    }
    return {
      command: python,
      args: [join(skill, "scripts", "new_film.py"), filmName, "--where", target],
      cwd: target,
    };
  }

  if (!quality || !QUALITIES.has(quality as BlenderMotionQuality)) {
    throw new Error("Invalid render quality: choose glance, small, or full.");
  }
  return {
    command: python,
    args: [join(skill, "scripts", "render_film.py"), ...(action === "join" ? ["join"] : []), quality],
    cwd: target,
  };
}

export async function importBlenderRender(
  filmDir: string,
  projectDir: string,
  source = "out/full/film.mov",
  assetPath = `blender/${basename(resolve(filmDir))}.mov`,
): Promise<ImportedBlenderRender> {
  const film = resolve(filmDir);
  const project = resolve(projectDir);
  const sourcePath = resolve(film, source);
  const assetsRoot = join(project, "assets");
  const destination = resolve(assetsRoot, assetPath);
  const sourceRelative = relative(film, sourcePath);
  const destinationRelative = relative(assetsRoot, destination);
  if (sourceRelative.startsWith(`..${sep}`) || isAbsolute(sourceRelative)) {
    throw new Error("Render source must be inside the Blender film workspace.");
  }
  if (!destinationRelative || destinationRelative.startsWith(`..${sep}`) || isAbsolute(destinationRelative)) {
    throw new Error("Asset path must stay inside the Orbital project's assets directory.");
  }
  if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
    throw new Error(`Rendered output not found: ${sourcePath}`);
  }
  await mkdir(assetsRoot, { recursive: true });
  await mkdir(resolve(assetsRoot, destinationRelative, ".."), { recursive: true });
  try {
    await copyFile(sourcePath, destination, 1);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`Orbital asset already exists: ${destination}`);
    }
    throw error;
  }
  return { path: destination, src: destinationRelative.split(sep).join("/") };
}

export async function runBlenderMotionCommand(
  command: BlenderMotionCommand,
  options: { signal?: AbortSignal; onOutput?: (chunk: string) => void } = {},
): Promise<{ code: number; output: string }> {
  const output: string[] = [];
  const child = spawn(command.command, command.args, {
    cwd: command.cwd,
    env: { ...process.env, SKILL: command.args[0] ? dirname(dirname(command.args[0])) : undefined },
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const receive = (chunk: Buffer): void => {
    const text = chunk.toString();
    output.push(text);
    options.onOutput?.(text);
  };
  child.stdout.on("data", receive);
  child.stderr.on("data", receive);

  const abort = (): void => {
    child.kill("SIGTERM");
  };
  if (options.signal) {
    if (options.signal.aborted) abort();
    else options.signal.addEventListener("abort", abort, { once: true });
  }

  return new Promise((resolvePromise, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (options.signal) options.signal.removeEventListener("abort", abort);
      resolvePromise({ code: code ?? 1, output: output.join("") });
    });
  });
}

export function requireAbsoluteDirectory(path: string, label: string): string {
  const absolute = resolve(path);
  if (!isAbsolute(absolute) || !existsSync(absolute) || !statSync(absolute).isDirectory()) {
    throw new Error(`${label} not found: ${absolute}`);
  }
  return absolute;
}
