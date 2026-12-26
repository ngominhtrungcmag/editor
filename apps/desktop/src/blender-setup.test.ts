import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BLENDER_SKILL_REPOSITORY, blenderSetupCommands, checkBlender } from "./blender-setup";

describe("Blender setup", () => {
  it("uses a fixed upstream repository and installs the required Python parts", () => {
    expect(blenderSetupCommands("python3")).toEqual({
      python: "python3",
      clone: ["clone", "--depth", "1", BLENDER_SKILL_REPOSITORY],
      dependencies: ["-m", "pip", "install", "--user", "numpy", "scipy", "pillow"],
    });
  });

  it("reads the report of a check that found something missing, and says when there is no skill", async () => {
    const skill = mkdtempSync(join(tmpdir(), "orbital-blender-skill-"));
    writeFileSync(join(skill, "SKILL.md"), "");
    const checks = [{ name: "Blender", state: "missing", text: "not found", fix: "brew install --cask blender" }];
    const missing = () => Promise.reject(Object.assign(new Error("exit 1"), { stdout: JSON.stringify({ ready: false, checks }) }));
    expect(await checkBlender([undefined, skill], missing)).toEqual({ skillDir: skill, ready: false, checks });
    expect(await checkBlender(["/nowhere"], missing)).toEqual({ skillDir: null, ready: false, checks: [] });
    await expect(checkBlender([skill], () => Promise.reject(new Error("no python")))).rejects.toThrow("no python");
  });
});
