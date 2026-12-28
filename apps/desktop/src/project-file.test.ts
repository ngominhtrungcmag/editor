/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  descriptorPathForProject,
  parseProjectFile,
  projectFileContents,
  projectFileFromArgv,
  projectPathFromDescriptor,
} from "./project-file";

describe("project file descriptors", () => {
  const root = resolve("Projects");
  const file = join(root, "MyVideo.orbital");

  it("parses and resolves a relative project path from the descriptor", () => {
    const descriptor = parseProjectFile('{"version":1,"projectPath":"./MyVideo"}', file);

    expect(projectPathFromDescriptor(descriptor, file)).toBe(join(root, "MyVideo"));
  });

  it("accepts an absolute project path", () => {
    const projectPath = resolve("Work", "Video ");
    const descriptor = parseProjectFile(JSON.stringify({ version: 1, projectPath }), file);

    expect(projectPathFromDescriptor(descriptor, file)).toBe(projectPath);
  });

  it.each([
    ["invalid JSON", "{"],
    ["unsupported version", '{"version":2,"projectPath":"./MyVideo"}'],
    ["missing path", '{"version":1}'],
    ["NUL path", JSON.stringify({ version: 1, projectPath: "a\0b" })],
  ])("rejects %s", (_name, text) => {
    expect(() => parseProjectFile(text, file)).toThrow();
  });

  it("creates a sibling descriptor path and portable contents", () => {
    expect(descriptorPathForProject(join(root, "MyVideo"))).toBe(file);
    expect(projectFileContents(join(root, "MyVideo"), file)).toBe(
      '{\n  "version": 1,\n  "projectPath": "MyVideo"\n}\n',
    );
  });

  it("uses the launching instance's working directory and ignores flags and URLs", () => {
    const argv = ["exe.orbital", "--log=bad.orbital", "diffusion://auth/bad.orbital", "media.mp4"];
    expect(projectFileFromArgv(argv, root)).toBeNull();
    expect(projectFileFromArgv([...argv, "My Film.ORBITAL"], root)).toBe(join(root, "My Film.ORBITAL"));
    expect(projectFileFromArgv(["app", file], resolve("elsewhere"))).toBe(file);
  });
});
