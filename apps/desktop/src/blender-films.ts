import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, join, resolve, win32 } from "node:path";

import type { BlenderCli } from "./blender-cli";
import { readBlenderImports, recordRenderImport, rendersOf, renderStamp } from "./blender-imports";
import { blenderEnv } from "./blender-setup";
import type { BlenderFilm, BlenderQuality, BlenderQueueAction, BlenderRenderMode, BlenderVersion } from "./main-channels";

const QUALITIES: BlenderQuality[] = ["glance", "small", "full"];
const SAFE_NAME = /^(?!\.+$)[\w.-]+$/;

type Shot = { name: string; frames: number };
type Cut = { fps: number; size: string; shots: Shot[] };
type RenderTask = { dir: string; skillDir: string; quality: BlenderQuality; mode: BlenderRenderMode };
type QueueEntry = { task: RenderTask; state: "queued" | "paused" };
type Job = {
  task: RenderTask;
  running?: { child: ChildProcess; startedAt: number; startDone: number };
  stopped: boolean;
  killTimer?: NodeJS.Timeout;
  termination?: Promise<void>;
};

/** The CLI, Python and Blender share a POSIX process group. */
function signalRenderGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch { /* The group already exited. */ }
}

function stopWindowsRender(child: ChildProcess, pid: number): Promise<void> {
  const system = win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
  return new Promise((resolve) => {
    execFile(system, ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 10_000 }, (error) => {
      if (error && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      resolve();
    });
  });
}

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
  const blends = entries(dir).filter((file) => file.endsWith(".blend"));
  const assets = entries(join(dir, "assets")).map((file) => join("assets", file));
  return ["cut.py", "render.json", ...blends, ...assets, ...scenes.map((file) => join("scenes", file))].map((file) => join(dir, file));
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

function readVersion(dir: string, quality: BlenderQuality, cut: Cut | null, changed: number, shared = cut ? newest(sharedSources(dir, cut)) : 0): BlenderVersion {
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

const finalRender = (dir: string) => join(dir, "out", "full", "film.mov");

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
  try {
    return file ? readFileSync(file, "utf8").trim().slice(-4000) : "";
  } catch {
    return "";
  }
}

/** The Blender films and their shared render queue. Lives in main, so closing a panel stops nothing. */
export class BlenderFilms {
  private readonly pending = new Map<string, QueueEntry>();
  private readonly errors = new Map<string, NonNullable<BlenderFilm["error"]>>();
  private readonly binary: () => string | BlenderCli | null;
  private readonly importing = new Map<string, Promise<{ output: unknown }>>();
  private active: Job | null = null;
  private closed = false;

  constructor(binary: () => string | BlenderCli | null) {
    this.binary = binary;
  }

  list(projectDir: string, extra: string[]): BlenderFilm[] {
    const imports = readBlenderImports(projectDir);
    const inside = [join(projectDir, "blender"), projectDir]
      .flatMap((parent) => entries(parent).map((name) => join(parent, name)))
      .filter(isFilm);
    const positions = new Map<string, number>();
    for (const [dir, entry] of this.pending) {
      if (entry.state === "queued") positions.set(dir, positions.size + 1);
    }
    return [...new Set([...inside, ...extra])]
      .map((dir) => this.read(dir, projectDir, imports, positions))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  private read(dir: string, projectDir: string, imports: ReturnType<typeof readBlenderImports>, positions?: ReadonlyMap<string, number>): BlenderFilm {
    const cut = readCut(dir);
    const name = basename(dir);
    const shared = cut ? newest(sharedSources(dir, cut)) : 0;
    const sources = cut
      ? [...cut.shots.map((shot) => join(dir, "scenes", `${shot.name}.py`)), join(dir, "look.txt"), join(dir, "sound", "film.wav")]
      : [join(dir, "cut.py")];
    const changed = Math.max(shared, newest(sources));
    const [glance, small, full] = QUALITIES.map((quality) => readVersion(dir, quality, cut, changed, shared)) as [BlenderVersion, BlenderVersion, BlenderVersion];
    const versions = { glance, small, full };
    const copies = rendersOf(projectDir, dir, renderStamp(finalRender(dir)), imports);

    const key = resolve(dir);
    const job = this.active?.task.dir === key ? this.active : null;
    const entry = this.pending.get(key);
    let secondsLeft: number | null = null;
    if (job?.running) {
      const { done, total } = versions[job.task.quality];
      const { startDone, startedAt } = job.running;
      const made = done - startDone;
      if (made >= 4) secondsLeft = Math.round(((total - done) * (Date.now() - startedAt)) / made / 1000);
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
      added: copies.current !== null,
      importedAssets: copies.assets,
      job: job ? { quality: job.task.quality, secondsLeft } : null,
      ...(entry && { queue: { quality: entry.task.quality, state: entry.state, position: positions?.get(key) ?? null } }),
      error: this.errors.get(key) ?? null,
    };
  }

  async create(projectDir: string, skillDir: string, prompt: string): Promise<{ dir: string }> {
    const where = join(projectDir, "blender");
    await mkdir(where, { recursive: true });
    const name = freeName(filmName(prompt), (candidate) => existsSync(join(where, candidate)));
    await this.run(["create", name, "--where", where, "--skill-dir", skillDir]).result;
    return { dir: join(where, name) };
  }

  async render(dir: string, skillDir: string, quality: BlenderQuality, mode: BlenderRenderMode = "auto"): Promise<void> {
    if (!QUALITIES.includes(quality)) throw new Error("Unknown render quality.");
    if (mode !== "auto" && mode !== "low-load" && mode !== "cpu") throw new Error("Unknown render mode.");
    if (this.closed) throw new Error("The render queue is shutting down.");
    dir = resolve(dir);
    if (!isFilm(dir)) throw new Error("The film folder was not found.");
    const existing = this.pending.get(dir)?.task ?? (this.active?.task.dir === dir ? this.active.task : null);
    if (existing) {
      if (existing.quality === quality && existing.mode === mode && existing.skillDir === skillDir) return;
      throw new Error(`“${basename(dir)}” already has a render. Cancel it or wait for it to finish.`);
    }
    this.errors.delete(dir);
    this.pending.set(dir, { task: { dir, skillDir, quality, mode }, state: "queued" });
    this.startNext();
  }

  setQueueState(dir: string, action: BlenderQueueAction): void {
    const key = resolve(dir);
    const entry = this.pending.get(key);
    const job = this.active?.task.dir === key ? this.active : null;
    switch (action) {
      case "pause":
        if (entry) entry.state = "paused";
        else if (job && !job.stopped) {
          this.pending.set(key, { task: job.task, state: "paused" });
          this.stopJob(job);
        }
        break;
      case "resume":
        if (entry?.state !== "paused") return;
        // Paused work gives up its old queue position.
        this.pending.delete(key);
        this.pending.set(key, { task: entry.task, state: "queued" });
        break;
      case "cancel":
        this.pending.delete(key);
        if (job) this.stopJob(job);
        break;
      default:
        throw new Error("Unknown render queue action.");
    }
    this.startNext();
  }

  stop(dir: string): void {
    const key = resolve(dir);
    if (this.active?.task.dir === key) this.setQueueState(key, "cancel");
  }

  stopAll(): void {
    this.closed = true;
    this.pending.clear();
    if (this.active) this.stopJob(this.active);
  }

  private startNext(): void {
    if (this.closed || this.active) return;
    const next = [...this.pending.values()].find((entry) => entry.state === "queued");
    if (!next) return;
    this.pending.delete(next.task.dir);
    const job: Job = { task: next.task, stopped: false };
    this.active = job;
    void this.runRender(job);
  }

  private async runRender(job: Job): Promise<void> {
    const { dir, skillDir, quality, mode } = job.task;
    try {
      if (!isFilm(dir)) throw new Error("The film folder was not found.");
      await dropStaleFrames(dir, quality);
      if (job.stopped) return;

      const startDone = readVersion(dir, quality, readCut(dir), 0).done;
      const { child, result } = this.run(["render", dir, "--quality", quality, "--skill-dir", skillDir], mode);
      job.running = { child, startedAt: Date.now(), startDone };
      await result;
    } catch (error) {
      if (job.stopped) return;
      const failure = renderFailure(error instanceof Error ? error.message : String(error));
      const detail = failure.shot ? shotLog(dir, quality, failure.shot) : "";
      this.errors.set(dir, { quality, ...failure, log: [failure.log, detail].filter(Boolean).join("\n\n") });
    } finally {
      if (job.killTimer) clearTimeout(job.killTimer);
      // A descendant can outlive the CLI after SIGTERM. Clean up its group before handing off.
      if (job.stopped && job.running && process.platform !== "win32") signalRenderGroup(job.running.child, "SIGKILL");
      if (job.termination) await job.termination;
      this.active = null;
      this.startNext();
    }
  }

  private stopJob(job: Job): void {
    const child = job.running?.child;
    if (this.closed && child?.pid && process.platform !== "win32") {
      // The application may quit before a graceful termination timer runs.
      job.stopped = true;
      signalRenderGroup(child, "SIGKILL");
      return;
    }
    if (job.stopped) return;
    job.stopped = true;
    if (!child?.pid) return;
    if (process.platform === "win32") {
      job.termination = stopWindowsRender(child, child.pid);
      return;
    }
    signalRenderGroup(child, "SIGTERM");
    job.killTimer = setTimeout(() => signalRenderGroup(child, "SIGKILL"), 2000).unref();
  }

  async add(dir: string, projectDir: string): Promise<{ output: unknown }> {
    projectDir = resolve(projectDir);
    // Serialize copies within a project so two imports cannot claim the same name.
    const previous = this.importing.get(projectDir);
    const request = (previous ?? Promise.resolve()).catch(() => {}).then(() => this.copyFinal(dir, projectDir));
    this.importing.set(projectDir, request);
    try {
      return await request;
    } finally {
      if (this.importing.get(projectDir) === request) this.importing.delete(projectDir);
    }
  }

  private async copyFinal(dir: string, projectDir: string): Promise<{ output: unknown }> {
    const renderPath = finalRender(dir);
    const stamp = renderStamp(renderPath);
    if (!stamp) throw new Error("Render a final version first.");
    const imports = readBlenderImports(projectDir);
    const film = this.read(dir, projectDir, imports);
    if (!film.found || film.versions.full.stale || film.job?.quality === "full") throw new Error("Wait for an up-to-date final render before importing.");
    const copy = rendersOf(projectDir, dir, stamp, imports).current;
    if (copy) return { output: { data: { src: copy } } };
    const name = freeName(basename(dir), (candidate) => existsSync(join(projectDir, "assets", "blender", `${candidate}.mov`)));
    const file = `${name}.mov`;
    const output = await this.run(["import", dir, projectDir, "--asset", `blender/${file}`]).result;
    if (renderStamp(renderPath) !== stamp) {
      await rm(join(projectDir, "assets", "blender", file), { force: true });
      throw new Error("The final render changed during import. Try again after it finishes.");
    }
    await recordRenderImport(projectDir, dir, file, stamp);
    return { output };
  }

  private run(args: string[], mode: BlenderRenderMode = "auto"): { child: ChildProcess; result: Promise<unknown> } {
    const binary = this.binary();
    if (!binary) throw new Error("Orbital CLI is unavailable. Build or install the CLI first.");
    const cli = typeof binary === "string" ? { executable: binary, args: [] } : binary;
    const env = { ...blenderEnv(), ...cli.env };
    if (mode !== "auto") env.LANES = "1";
    if (mode === "cpu") env.DEVICE = "cpu";
    const child = spawn(cli.executable, [...cli.args, "blender", ...args, "--json"], {
      env,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout = (stdout + chunk.toString()).slice(-512 * 1024); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-16 * 1024); });
    const result = new Promise<unknown>((resolve, reject) => {
      let processError: Error | undefined;
      child.on("error", (error) => { processError = error; });
      child.once("close", (code) => {
        if (processError) return reject(processError);
        let output: { error?: { message?: string } } | null = null;
        try { output = JSON.parse(stdout); } catch { /* not the CLI's envelope */ }
        if (code === 0 && output) resolve(output);
        else reject(new Error(output?.error?.message ?? (stderr.trim() || `The Orbital CLI stopped (${code}).`)));
      });
    });
    return { child, result };
  }
}
