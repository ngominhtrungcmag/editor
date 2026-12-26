import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildBlenderMotionArgs, importBlenderRender, resolveBlenderMotionSkillDir } from "./blender-motion";
import { createCliProgram } from "./index";

async function runCli(args: string[]): Promise<{ stdout: string[]; stderr: string[]; exitCode: number }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exitCode = -1;
  const program = createCliProgram({
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
    setExitCode: (code) => {
      exitCode = code;
    },
  });
  await program.parseAsync(["node", "orbital", ...args], { from: "node" });
  return { stdout, stderr, exitCode };
}

describe("Blender Motion Graphics external renderer", () => {
  it("builds an argv-only render command without shell interpolation", () => {
    expect(buildBlenderMotionArgs("render", "/skills/blender-motion", "/films/launch", "small")).toEqual({
      command: "python3",
      args: ["/skills/blender-motion/scripts/render_film.py", "small"],
      cwd: "/films/launch",
    });
    expect(buildBlenderMotionArgs("join", "/skills/blender-motion", "/films/launch", "small").args).toEqual(["/skills/blender-motion/scripts/render_film.py", "join", "small"]);
  });

  it("builds a create command with a validated film name", () => {
    expect(buildBlenderMotionArgs("create", "/skills/blender-motion", "/films", undefined, "product-launch")).toEqual({
      command: "python3",
      args: ["/skills/blender-motion/scripts/new_film.py", "product-launch", "--where", "/films"],
      cwd: "/films",
    });
  });

  it("rejects shell-sensitive film names and unsupported qualities", () => {
    expect(() => buildBlenderMotionArgs("create", "/skills", "/films", undefined, "launch;rm")).toThrow("film name");
    expect(() => buildBlenderMotionArgs("render", "/skills", "/films", "ultra")).toThrow("quality");
  });

  it("imports a rendered film into the Orbital asset library without overwriting", async () => {
    const root = mkdtempSync(join(tmpdir(), "orbital-blender-import-"));
    const film = join(root, "film");
    const project = join(root, "project");
    mkdirSync(join(film, "out", "full"), { recursive: true });
    mkdirSync(project, { recursive: true });
    writeFileSync(join(film, "out", "full", "film.mov"), "rendered video");

    const imported = await importBlenderRender(film, project);
    expect(imported.src).toBe("blender/film.mov");
    expect(readFileSync(imported.path, "utf8")).toBe("rendered video");
    await expect(importBlenderRender(film, project)).rejects.toThrow("already exists");
  });

  it("returns a versioned input error for an unsupported render quality", async () => {
    const root = mkdtempSync(join(tmpdir(), "orbital-blender-cli-"));
    const skill = join(root, "skill");
    const film = join(root, "film");
    mkdirSync(skill, { recursive: true });
    mkdirSync(film, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "# skill\n");

    const result = await runCli(["blender", "render", film, "--skill-dir", skill, "--quality", "ultra", "--json"]);
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout[0]!)).toMatchObject({
      command: "blender render",
      status: "input_error",
      error: { code: "BLENDER_RENDER_INPUT" },
    });
  });

  it("uses an explicit skill directory before environment defaults", () => {
    const root = mkdtempSync(join(tmpdir(), "orbital-blender-skill-"));
    const explicit = join(root, "explicit");
    const env = join(root, "env");
    for (const dir of [explicit, env]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), "# skill\n");
    }
    expect(resolveBlenderMotionSkillDir(explicit, { ORBITAL_BLENDER_SKILL: env })).toBe(explicit);
    expect(resolveBlenderMotionSkillDir(undefined, { ORBITAL_BLENDER_SKILL: env })).toBe(env);
  });
});
