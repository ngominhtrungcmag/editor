import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BlenderFilms } from "./blender-films";

let workspace: string;
let cli: string;
let log: string;
let films: BlenderFilms;

type Launch = { dir: string; quality: string; LANES?: string; DEVICE?: string; ENGINE?: string };

function makeFilm(name: string): string {
  const dir = join(workspace, name, "blender", "shot");
  mkdirSync(join(dir, "scenes"), { recursive: true });
  writeFileSync(join(dir, "cut.py"), "");
  writeFileSync(join(dir, "cut.json"), JSON.stringify({ shots: [{ name: "first", frames: 6 }] }));
  writeFileSync(join(dir, "scenes", "first.py"), "");
  return dir;
}

const view = (dir: string) => films.list(dirname(dirname(dir)), [dir])[0]!;
const launches = (): Launch[] => {
  const text = existsSync(log) ? readFileSync(log, "utf8").trim() : "";
  return text ? text.split("\n").map((line) => JSON.parse(line) as Launch) : [];
};
const finish = (dir: string, status = "ok") => writeFileSync(join(dir, "finish"), status);

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "orbital-blender-queue-"));
  cli = join(workspace, "render.cjs");
  log = join(workspace, "launches.jsonl");
  writeFileSync(cli, `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const [, , , , dir, , quality] = process.argv;
const { LANES, DEVICE, ENGINE } = process.env;
if (existsSync(join(dir, "hold-on-stop"))) {
  process.on("SIGTERM", () => writeFileSync(join(dir, "received-stop"), ""));
}
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ dir, quality, LANES, DEVICE, ENGINE }) + "\\n");
const timer = setInterval(() => {
  const file = join(dir, "finish");
  if (!existsSync(file)) return;
  const status = readFileSync(file, "utf8");
  if (!status) return;
  clearInterval(timer);
  if (status === "ok") console.log(JSON.stringify({ data: {} }));
  else {
    console.log(JSON.stringify({ error: { message: status } }));
    process.exitCode = 3;
  }
}, 20);
`);
  chmodSync(cli, 0o755);
  films = new BlenderFilms(() => cli);
});

afterEach(async () => {
  films.stopAll();
  await vi.waitFor(() => {
    for (const { dir } of launches()) expect(view(dir).job).toBeNull();
  });
  rmSync(workspace, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe.skipIf(process.platform === "win32")("Blender render queue", () => {
  it("runs one film at a time across projects, advances after errors, and keeps per-request render modes", async () => {
    const first = makeFilm("first-project");
    const second = makeFilm("second-project");
    const third = makeFilm("third-project");
    vi.stubEnv("LANES", "7");
    vi.stubEnv("DEVICE", "metal");
    vi.stubEnv("ENGINE", "CYCLES");

    await Promise.all([
      films.render(first, "/skill", "small"),
      films.render(second, "/skill", "full", "low-load"),
      films.render(third, "/skill", "glance", "cpu"),
      films.render(`${second}${sep}.`, "/skill", "full", "low-load"),
    ]);
    await expect(films.render(second, "/skill", "full", "cpu")).rejects.toThrow("already has a render");
    films.stop(second); // Legacy stop applies to the active render only.
    expect(view(second).queue).toEqual({ quality: "full", state: "queued", position: 1 });
    expect(view(third).queue).toEqual({ quality: "glance", state: "queued", position: 2 });

    films.setQueueState(second, "pause");
    expect(view(second).queue).toEqual({ quality: "full", state: "paused", position: null });
    expect(view(third).queue?.position).toBe(1);
    films.setQueueState(second, "resume");
    films.setQueueState(second, "resume");
    expect(view(second).queue?.position).toBe(2);
    await vi.waitFor(() => expect(launches()).toEqual([{ dir: first, quality: "small", LANES: "7", DEVICE: "metal", ENGINE: "CYCLES" }]));

    finish(first);
    await vi.waitFor(() => expect(launches()).toHaveLength(2));
    expect(view(first)).toMatchObject({ job: null, error: null });
    expect(view(second).queue?.position).toBe(1);
    expect(launches()[1]).toEqual({ dir: third, quality: "glance", LANES: "1", DEVICE: "cpu", ENGINE: "CYCLES" });

    finish(third, "could not be drawn: first");
    await vi.waitFor(() => expect(launches()).toHaveLength(3));
    expect(view(third).error).toMatchObject({ quality: "glance", shot: "first", message: "could not be drawn: first" });
    expect(launches()[2]).toEqual({ dir: second, quality: "full", LANES: "1", DEVICE: "metal", ENGINE: "CYCLES" });
    finish(second);
    await vi.waitFor(() => expect(view(second).job).toBeNull());
  });

  it("pauses a running film, resumes with its completed frames, and cancels pending or active work", async () => {
    const first = makeFilm("first-project");
    const second = makeFilm("second-project");
    const cancelled = makeFilm("cancelled-project");
    await films.render(first, "/skill", "full", "cpu");
    await vi.waitFor(() => expect(launches()).toHaveLength(1));
    const frame = join(first, "frames", "full", "first", "00001.png");
    mkdirSync(dirname(frame), { recursive: true });
    writeFileSync(frame, "saved frame");

    await films.render(second, "/skill", "glance");
    await films.render(cancelled, "/skill", "small");
    films.setQueueState(cancelled, "cancel");
    films.setQueueState(cancelled, "cancel");
    expect(view(cancelled).queue).toBeUndefined();

    films.setQueueState(first, "pause");
    expect(view(first)).toMatchObject({ job: { quality: "full" }, queue: { state: "paused", position: null } });
    await vi.waitFor(() => expect(view(first)).toMatchObject({ job: null, error: null }));
    await vi.waitFor(() => expect(launches().map(({ dir }) => dir)).toEqual([first, second]));
    expect(view(first).versions.full.done).toBe(1);

    await films.render(first, "/skill", "full", "cpu"); // Duplicate goes through Resume, not a second render.
    expect(view(first).queue?.state).toBe("paused");
    films.setQueueState(first, "resume");
    films.setQueueState(second, "cancel");
    await vi.waitFor(() => expect(launches().map(({ dir }) => dir)).toEqual([first, second, first]));
    expect(launches()[2]).toMatchObject({ quality: "full", LANES: "1", DEVICE: "cpu" });
    expect(view(second).error).toBeNull();
    expect(readFileSync(frame, "utf8")).toBe("saved frame");
    finish(first);
    await vi.waitFor(() => expect(view(first).job).toBeNull());
  });

  it("can cancel pre-spawn and releases the slot after a child cannot be started", async () => {
    const cancelled = makeFilm("cancelled-project");
    const broken = makeFilm("broken-project");
    const next = makeFilm("next-project");
    const binary = vi.fn<() => string>().mockReturnValueOnce(join(workspace, "missing-cli")).mockReturnValue(cli);
    films = new BlenderFilms(binary);

    const accepted = [
      films.render(cancelled, "/skill", "full"),
      films.render(broken, "/skill", "full"),
      films.render(next, "/skill", "full"),
    ];
    films.setQueueState(cancelled, "cancel");
    await Promise.all(accepted);
    await vi.waitFor(() => expect(launches()).toMatchObject([{ dir: next }]));
    expect(binary).toHaveBeenCalledTimes(2);
    expect(view(cancelled)).toMatchObject({ job: null, error: null });
    expect(view(broken).error?.message).toContain("ENOENT");
    finish(next);
    await vi.waitFor(() => expect(view(next).job).toBeNull());
  });

  it("waits for the previous process to close even if its pause was already resumed", async () => {
    const first = makeFilm("first-project");
    const second = makeFilm("second-project");
    writeFileSync(join(first, "hold-on-stop"), "");
    await films.render(first, "/skill", "full");
    await vi.waitFor(() => expect(launches()).toHaveLength(1));
    await films.render(second, "/skill", "glance");

    films.setQueueState(first, "pause");
    films.setQueueState(first, "resume");
    await vi.waitFor(() => expect(existsSync(join(first, "received-stop"))).toBe(true));
    expect(view(first)).toMatchObject({ job: { quality: "full" }, queue: { state: "queued", position: 2 } });
    expect(view(second)).toMatchObject({ job: null, queue: { state: "queued", position: 1 } });
    expect(launches().map(({ dir }) => dir)).toEqual([first]);

    films.setQueueState(first, "cancel");
    finish(first);
    await vi.waitFor(() => expect(launches().map(({ dir }) => dir)).toEqual([first, second]));
    expect(view(first)).toMatchObject({ job: null, error: null });
    expect(view(first).queue).toBeUndefined();
    finish(second);
    await vi.waitFor(() => expect(view(second).job).toBeNull());
  });

  it("stops on shutdown and never starts waiting or paused work", async () => {
    const first = makeFilm("first-project");
    const second = makeFilm("second-project");
    const third = makeFilm("third-project");
    await films.render(first, "/skill", "small");
    await vi.waitFor(() => expect(launches()).toHaveLength(1));
    await films.render(second, "/skill", "glance");
    await films.render(third, "/skill", "full");
    films.setQueueState(third, "pause");

    films.stopAll();
    films.setQueueState(third, "resume");
    await vi.waitFor(() => expect(view(first)).toMatchObject({ job: null, error: null }));
    expect(view(second).queue).toBeUndefined();
    expect(view(third).queue).toBeUndefined();
    expect(launches().map(({ dir }) => dir)).toEqual([first]);
    await expect(films.render(second, "/skill", "glance")).rejects.toThrow("shutting down");
  });
});
