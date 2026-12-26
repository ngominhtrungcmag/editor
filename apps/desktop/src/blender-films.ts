import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";

import { blenderEnv } from "./blender-setup";
import type { BlenderFilm, BlenderQuality, BlenderVersion } from "./main-channels";

const QUALITIES: BlenderQuality[] = ["glance", "small", "full"];
const SAFE_NAME = /^(?!\.+$)[\w.-]+$/;

type Shot = { name: string; frames: number };
type Cut = { fps: number; size: string; shots: Shot[] };
type Job = { quality: BlenderQuality; child: ChildProcess; startedAt: number; startDone: number; stopped: boolean };

const mtime = (path: string): number => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};

const entries = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

const isFilm = (dir: string) => existsSync(join(dir, "cut.py")) && existsSync(join(dir, "scenes"));

/** The film's clock; null until the agent has written it. Shot names become paths, so only plain ones count. */
function readCut(dir: string): Cut | null {
  try {
    const cut = JSON.parse(readFileSync(join(dir, "cut.json"), "utf8")) as Partial<Cut>;
    const shots = (cut.shots ?? []).filter((shot) => SAFE_NAME.test(shot.name) && shot.frames > 0);
    return shots.length ? { fps: cut.fps || 30, size: cut.size ?? "1920x1080", shots } : null;
  } catch {
    return null;
  }
}

const framesOf = (dir: string, quality: BlenderQuality, shot: string): string[] =>
  entries(join(dir, "frames", quality, shot))
    .filter((file) => /^\d{5}\.png$/.test(file))
    .sort()
    .map((file) => join(dir, "frames", quality, shot, file));

/** Files every shot depends on. cut.json is left out: running cut.py rewrites it even when nothing changed. */
function sharedSources(dir: string, cut: Cut): string[] {
  const own = new Set(cut.shots.map((shot) => `${shot.name}.py`));
  const scenes = entries(join(dir, "scenes")).filter((file) => file.endsWith(".py") && !own.has(file));
  return ["cut.py", "render.json", ...scenes.map((file) => join("scenes", file))].map((file) => join(dir, file));
}

const newest = (paths: string[]): number => Math.max(0, ...paths.map(mtime));

/** The renderer never draws a picture twice, so pictures older than their scene have to go first. */
export async function dropStaleFrames(dir: string, quality: BlenderQuality): Promise<void> {
  const cut = readCut(dir);
  if (!cut) return;
  const shared = newest(sharedSources(dir, cut));
  for (const shot of cut.shots) {
    const frames = framesOf(dir, quality, shot.name);
    if (!frames.length) continue;
    const changed = Math.max(shared, mtime(join(dir, "scenes", `${shot.name}.py`)));
    if (changed > Math.min(...frames.map(mtime))) await rm(join(dir, "frames", quality, shot.name), { recursive: true, force: true });
  }
}

function readVersion(dir: string, quality: BlenderQuality, cut: Cut | null, changed: number): BlenderVersion {
  const shared = cut ? newest(sharedSources(dir, cut)) : 0;
  const drawn = (shot: Shot) => {
    const frames = framesOf(dir, quality, shot.name);
    // The first picture is drawn first, so its age speaks for the shot; this runs every two seconds.
    if (!frames[0] || Math.max(shared, mtime(join(dir, "scenes", `${shot.name}.py`))) > mtime(frames[0])) return 0;
    return Math.min(wanted(shot), frames.length);
  };
  const path = join(dir, "out", quality, "film.mov");
  const updatedAt = mtime(path);
  // `glance` draws every second picture.
  const wanted = (shot: Shot) => (quality === "glance" ? Math.ceil(shot.frames / 2) : shot.frames);
  return {
    path: updatedAt ? path : null,
    updatedAt,
    stale: updatedAt > 0 && changed > updatedAt,
    done: (cut?.shots ?? []).reduce((sum, shot) => sum + drawn(shot), 0),
    total: (cut?.shots ?? []).reduce((sum, shot) => sum + wanted(shot), 0),
  };
}

/** The copy of the film's current final render in the project's assets, if it was made. */
function currentCopy(dir: string, projectDir: string): string | null {
  const name = basename(dir);
  const rendered = mtime(join(dir, "out", "full", "film.mov"));
  const assets = join(projectDir, "assets", "blender");
  const ours = (file: string) => file.startsWith(name) && /^(-v\d+)?\.mov$/.test(file.slice(name.length));
  return (rendered && entries(assets).find((file) => ours(file) && mtime(join(assets, file)) >= rendered)) || null;
}

/** "A sheet of red silk falls" → "sheet-of-red-silk". */
export function filmName(prompt: string): string {
  const words = prompt
    .replace(/đ/gi, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? [];
  const start = ["a", "an", "the"].includes(words[0] ?? "") ? 1 : 0;
  return words.slice(start, start + 4).join("-").slice(0, 40).replace(/-$/, "") || "shot";
}

/** The first of name, name-v2, name-v3… that is free. */
function freeName(name: string, taken: (name: string) => boolean): string {
  if (!taken(name)) return name;
  let n = 2;
  while (taken(`${name}-v${n}`)) n++;
  return `${name}-v${n}`;
}

/** What went wrong, and the log around it without its progress bar. */
export function renderFailure(output: string): { shot: string | null; message: string; log: string } {
  const lines = output
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line && !/^\[[# ]*\]/.test(line));
  const message = lines.at(-1) ?? "The render stopped without saying why.";
  // "fold could not be drawn: …" from a final, "could not be drawn: fold (…)" from a preview.
  const shot = /^([\w.-]+) could not be drawn/.exec(message)?.[1] ?? /^could not be drawn: ([\w.-]+)/.exec(message)?.[1] ?? null;
  return { shot, message, log: lines.join("\n") };
}

/** The end of the newest log Blender wrote for a shot: where the Python error is. */
function shotLog(dir: string, quality: BlenderQuality, shot: string): string {
  const logs = join(dir, "frames", quality, "log");
  const file = entries(logs)
    .filter((name) => name === `${shot}.log` || name.startsWith(`${shot}-`))
    .map((name) => join(logs, name))
    .sort((a, b) => mtime(b) - mtime(a))[0];
  return file ? readFileSync(file, "utf8").trim().slice(-4000) : "";
}

/** The Blender films of a project, and the one render that may run at a time. Lives in main, so closing the panel stops nothing. */
export class BlenderFilms {
  private readonly jobs = new Map<string, Job>();
  private readonly errors = new Map<string, NonNullable<BlenderFilm["error"]>>();
  private readonly binary: () => string | null;
  /** Between the click and the process, so two clicks cannot start two renders. */
  private starting = false;

  constructor(binary: () => string | null) {
    this.binary = binary;
  }

  list(projectDir: string, extra: string[]): BlenderFilm[] {
    const inside = [join(projectDir, "blender"), projectDir]
      .flatMap((parent) => entries(parent).map((name) => join(parent, name)))
      .filter(isFilm);
    return [...new Set([...inside, ...extra])]
      .map((dir) => this.read(dir, projectDir))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  private read(dir: string, projectDir: string): BlenderFilm {
    const cut = readCut(dir);
    const name = basename(dir);
    const sources = cut
      ? [...sharedSources(dir, cut), ...cut.shots.map((shot) => join(dir, "scenes", `${shot.name}.py`)), join(dir, "look.txt"), join(dir, "sound", "film.wav")]
      : [join(dir, "cut.py")];
    const changed = newest(sources);
    const [glance, small, full] = QUALITIES.map((quality) => readVersion(dir, quality, cut, changed)) as [BlenderVersion, BlenderVersion, BlenderVersion];
    const versions = { glance, small, full };

    const job = this.jobs.get(dir);
    let secondsLeft: number | null = null;
    if (job) {
      const { done, total } = versions[job.quality];
      const made = done - job.startDone;
      if (made >= 4) secondsLeft = Math.round(((total - done) * (Date.now() - job.startedAt)) / made / 1000);
    }
    return {
      dir,
      name,
      found: isFilm(dir),
      shots: cut?.shots.length ?? 0,
      seconds: cut ? Math.round(cut.shots.reduce((sum, shot) => sum + shot.frames, 0) / cut.fps) : 0,
      size: cut?.size ?? "1920x1080",
      updatedAt: Math.max(changed, glance.updatedAt, small.updatedAt, full.updatedAt),
      versions,
      added: currentCopy(dir, projectDir) !== null,
      job: job ? { quality: job.quality, secondsLeft } : null,
      error: this.errors.get(dir) ?? null,
    };
  }

  async create(projectDir: string, skillDir: string, prompt: string): Promise<{ dir: string }> {
    const where = join(projectDir, "blender");
    await mkdir(where, { recursive: true });
    const name = freeName(filmName(prompt), (candidate) => existsSync(join(where, candidate)));
    await this.run(["create", name, "--where", where, "--skill-dir", skillDir]).result;
    return { dir: join(where, name) };
  }

  async render(dir: string, skillDir: string, quality: BlenderQuality): Promise<void> {
    if (!QUALITIES.includes(quality)) throw new Error("Unknown render quality.");
    if (!isFilm(dir)) throw new Error("The film folder was not found.");
    if (this.starting) return;
    const busy = [...this.jobs.keys()][0];
    if (busy) throw new Error(`“${basename(busy)}” is still rendering. Stop it or wait for it to finish.`);
    this.errors.delete(dir);
    this.starting = true;
    try {
      await dropStaleFrames(dir, quality);
    } finally {
      this.starting = false;
    }

    const { child, result } = this.run(["render", dir, "--quality", quality, "--skill-dir", skillDir]);
    const job: Job = { quality, child, startedAt: Date.now(), startDone: readVersion(dir, quality, readCut(dir), 0).done, stopped: false };
    this.jobs.set(dir, job);
    void result
      .catch((error: Error) => {
        if (job.stopped) return;
        const failure = renderFailure(error.message);
        const detail = failure.shot ? shotLog(dir, quality, failure.shot) : "";
        this.errors.set(dir, { quality, ...failure, log: [failure.log, detail].filter(Boolean).join("\n\n") });
      })
      .finally(() => this.jobs.delete(dir));
  }

  stop(dir: string): void {
    const job = this.jobs.get(dir);
    if (!job) return;
    job.stopped = true;
    // The CLI, Python and Blender share a process group; Windows has none.
    if (job.child.pid && process.platform !== "win32") {
      try {
        process.kill(-job.child.pid, "SIGTERM");
        return;
      } catch { /* already gone */ }
    }
    job.child.kill("SIGTERM");
  }

  stopAll(): void {
    for (const dir of this.jobs.keys()) this.stop(dir);
  }

  async add(dir: string, projectDir: string): Promise<{ output: unknown }> {
    // The same render again is another clip, not another file.
    const copy = currentCopy(dir, projectDir);
    if (copy) return { output: { data: { src: `blender/${copy}` } } };
    const name = freeName(basename(dir), (candidate) => existsSync(join(projectDir, "assets", "blender", `${candidate}.mov`)));
    return { output: await this.run(["import", dir, projectDir, "--asset", `blender/${name}.mov`]).result };
  }

  private run(args: string[]): { child: ChildProcess; result: Promise<unknown> } {
    const binary = this.binary();
    if (!binary) throw new Error("Orbital CLI is unavailable. Build or install the CLI first.");
    const child = spawn(binary, ["blender", ...args, "--json"], {
      env: blenderEnv(),
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout = (stdout + chunk.toString()).slice(-512 * 1024); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-16 * 1024); });
    const result = new Promise<unknown>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => {
        let output: { error?: { message?: string } } | null = null;
        try { output = JSON.parse(stdout); } catch { /* not the CLI's envelope */ }
        if (code === 0 && output) resolve(output);
        else reject(new Error(output?.error?.message ?? (stderr.trim() || `The Orbital CLI stopped (${code}).`)));
      });
    });
    return { child, result };
  }
}
