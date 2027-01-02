import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BlenderFilms, dropStaleFrames, filmName, renderFailure } from "./blender-films";
import { recordRenderImport, renderStamp } from "./blender-imports";

let project: string;
let film: string;

/** Writes `path` in the film as if `age` seconds ago. */
function put(path: string, age: number, content = ""): void {
  const file = join(film, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
  const at = Date.now() / 1000 - age;
  utimesSync(file, at, at);
}

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "orbital-blender-films-"));
  film = join(project, "blender", "silk");
  put("cut.py", 100);
  put("scenes/open.py", 100);
  put("scenes/end.py", 100);
  put("cut.json", 100, JSON.stringify({ fps: 30, size: "1920x1080", shots: [{ name: "open", frames: 4 }, { name: "end", frames: 2 }, { name: "../../etc", frames: 9 }] }));
  for (const frame of ["open/00001", "open/00002", "end/00001"]) put(`frames/full/${frame}.png`, 50);
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

describe("Blender films", () => {
  it("finds the project's films with their shots, frames and versions", () => {
    put("out/glance/film.mov", 40);
    mkdirSync(join(project, "blender", "not-a-film"));
    const [found, ...rest] = new BlenderFilms(() => null).list(project, [film, join(project, "gone")]);
    expect(rest.map((entry) => [entry.name, entry.found])).toEqual([["gone", false]]);
    expect(found).toMatchObject({ name: "silk", shots: 2, seconds: 0, added: false });
    expect(found!.versions.full).toMatchObject({ path: null, done: 3, total: 6 });
    expect(found!.versions.glance).toMatchObject({ path: join(film, "out", "glance", "film.mov"), stale: false, total: 3 });
  });

  it("marks a render older than its scenes and drops only the pictures that changed", async () => {
    put("out/full/film.mov", 40);
    put("scenes/end.py", 10);
    expect(new BlenderFilms(() => null).list(project, [])[0]!.versions.full).toMatchObject({ stale: true, done: 2 });
    await dropStaleFrames(film, "full");
    expect(existsSync(join(film, "frames/full/open/00001.png"))).toBe(true);
    expect(existsSync(join(film, "frames/full/end"))).toBe(false);
  });

  it("invalidates pictures when a local Blender source file changes", async () => {
    put("out/full/film.mov", 40);
    put("prop.blend", 10);
    expect(new BlenderFilms(() => null).list(project, [])[0]!.versions.full).toMatchObject({ stale: true, done: 0 });
    await dropStaleFrames(film, "full");
    expect(existsSync(join(film, "frames/full/open"))).toBe(false);
  });

  it("names films from their prompt and reads the reason out of a render log", () => {
    expect(filmName("A sheet of red silk falls")).toBe("sheet-of-red-silk");
    expect(filmName("Tấm lụa đỏ rơi xuống")).toBe("tam-lua-do-roi");
    expect(filmName("絹")).toBe("shot");
    const message = "fold could not be drawn: frames/full/log/fold-first.log";
    expect(renderFailure(`\r\u001b[K  [###   ] 42%  1/2\n${message}`)).toEqual({ shot: "fold", message, log: message });
    expect(renderFailure("could not be drawn: turn (frames/glance/log)").shot).toBe("turn");
    expect(renderFailure("not enough room").shot).toBeNull();
  });

  it.skipIf(process.platform === "win32")("runs one render at a time, stops it with its children, and reports no error for a stop", async () => {
    const cli = join(project, "cli.sh");
    writeFileSync(cli, "#!/bin/sh\nsleep 60\n");
    chmodSync(cli, 0o755);
    const films = new BlenderFilms(() => cli);
    await Promise.all([films.render(film, "/skill", "full"), films.render(film, "/skill", "full")]);
    expect(films.list(project, [])[0]!.job).toEqual({ quality: "full", secondsLeft: null });
    await expect(films.render(film, "/skill", "small")).rejects.toThrow("already has a render");
    films.stop(film);
    await vi.waitFor(() => expect(films.list(project, [])[0]).toMatchObject({ job: null, error: null }));
  });

  it("reuses the copy of a render that is already in the project", async () => {
    put("out/full/film.mov", 40);
    mkdirSync(join(project, "assets", "blender"), { recursive: true });
    writeFileSync(join(project, "assets", "blender", "silk-v2.mov"), "");
    await recordRenderImport(project, film, "silk-v2.mov", renderStamp(join(film, "out/full/film.mov"))!);
    const films = new BlenderFilms(() => null);
    expect(films.list(project, [])[0]!.added).toBe(true);
    expect(await films.add(film, project)).toEqual({ output: { data: { src: "blender/silk-v2.mov" } } });
  });

  it.skipIf(process.platform === "win32")("imports under a name that is free", async () => {
    const cli = join(project, "cli.sh");
    writeFileSync(cli, '#!/bin/sh\nmkdir -p "$4/assets/blender"\ncp "$3/out/full/film.mov" "$4/assets/$6"\necho "{\\"data\\":{\\"src\\":\\"$6\\"}}"\n');
    chmodSync(cli, 0o755);
    put("out/full/film.mov", 40, "first render");
    const otherFilm = join(project, "external", "silk");
    mkdirSync(join(otherFilm, "scenes"), { recursive: true });
    mkdirSync(join(otherFilm, "out", "full"), { recursive: true });
    writeFileSync(join(otherFilm, "cut.py"), "");
    writeFileSync(join(otherFilm, "out", "full", "film.mov"), "distinct render");
    const films = new BlenderFilms(() => cli);
    expect(await Promise.all([films.add(film, project), films.add(otherFilm, project)])).toEqual([
      { output: { data: { src: "blender/silk.mov" } } },
      { output: { data: { src: "blender/silk-v2.mov" } } },
    ]);
    expect(await films.add(film, project)).toEqual({ output: { data: { src: "blender/silk.mov" } } });
  });
});
