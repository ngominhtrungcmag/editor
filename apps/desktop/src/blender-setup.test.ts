import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BLENDER_SKILL_REPOSITORY, blenderEnv, blenderSetupCommands, checkBlender } from "./blender-setup";

const discovery = vi.hoisted(() => ({ accessSync: vi.fn(), statSync: vi.fn(), readdirSync: vi.fn() }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, default: { ...fs, ...discovery } };
});

describe("Blender GUI environment", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    discovery.statSync.mockReturnValue({ isFile: () => true });
  });

  it("keeps custom tools and Homebrew ahead of the macOS app bundle", () => {
    const bundle = "/Applications/Blender.app/Contents/MacOS";
    const env = { PATH: "/custom/bin" };
    expect(blenderEnv(env, "darwin").PATH).toBe(`/custom/bin:/opt/homebrew/bin:/usr/local/bin:${bundle}`);
    expect(discovery.accessSync).toHaveBeenCalledWith(`${bundle}/blender`, expect.any(Number));
    discovery.accessSync.mockImplementation(() => { throw new Error("EACCES"); });
    expect(blenderEnv(env, "darwin").PATH).toBe("/custom/bin:/opt/homebrew/bin:/usr/local/bin");
    expect(env.PATH).toBe("/custom/bin");
  });

  it("appends the newest usable Windows release to the existing Path key", () => {
    const env = { Path: "C:\\custom", ProgramFiles: "D:\\Program Files" };
    const root = `${env.ProgramFiles}\\Blender Foundation`;
    discovery.readdirSync.mockReturnValue(["Blender 4.9", "Blender 4.10", "Blender 5.0", "Blender 6.0 backup"]);
    discovery.statSync.mockImplementation((file: string) => ({ isFile: () => !file.includes("5.0") }));
    expect(blenderEnv(env, "win32")).toEqual({ ...env, Path: `${env.Path};${root}\\Blender 4.10` });
    expect(discovery.readdirSync).toHaveBeenCalledWith(root);
    expect(discovery.statSync).toHaveBeenLastCalledWith(`${root}\\Blender 4.10\\blender.exe`);
  });

  it("avoids relative, remote and PATH-injecting roots and tolerates missing installations", () => {
    for (const ProgramFiles of [undefined, "relative", "\\\\server\\share", "C:\\tools;."]) {
      const env = { ProgramFiles };
      expect(blenderEnv(env, "win32")).toBe(env);
    }
    expect(discovery.readdirSync).not.toHaveBeenCalled();
    discovery.readdirSync.mockImplementation(() => { throw new Error("ENOENT"); });
    const env = { PROGRAMFILES: "C:\\Program Files", PATH: "C:\\custom" };
    expect(blenderEnv(env, "win32")).toBe(env);
    expect(blenderEnv(env, "linux")).toBe(env);
    expect(discovery.readdirSync).toHaveBeenCalledTimes(1);
  });
});

describe("Blender setup", () => {
  it("uses a fixed upstream repository and installs the required Python parts", () => {
    expect(blenderSetupCommands("python3")).toEqual({
      python: "python3",
      clone: ["clone", "--depth", "1", BLENDER_SKILL_REPOSITORY],
      dependencies: ["-m", "pip", "install", "--user", "numpy", "scipy", "pillow"],
    });
  });

  it("reads the report of a check that found something missing, and says when there is no skill", async ({ onTestFinished }) => {
    const skill = mkdtempSync(join(tmpdir(), "orbital-blender-skill-"));
    onTestFinished(() => rmSync(skill, { recursive: true, force: true }));
    writeFileSync(join(skill, "SKILL.md"), "");
    const checks = [{ name: "Blender", state: "missing", text: "not found", fix: "brew install --cask blender" }];
    const missing = () => Promise.reject(Object.assign(new Error("exit 1"), { stdout: JSON.stringify({ ready: false, checks }) }));
    expect(await checkBlender([undefined, skill], missing)).toEqual({ skillDir: skill, ready: false, checks });
    expect(await checkBlender(["/nowhere"], missing)).toEqual({ skillDir: null, ready: false, checks: [] });
    await expect(checkBlender([skill], () => Promise.reject(new Error("no python")))).rejects.toThrow("no python");
  });
});
