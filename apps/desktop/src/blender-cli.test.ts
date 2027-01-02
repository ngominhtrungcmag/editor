import { describe, expect, it } from "vitest";

import { blenderCli } from "./blender-cli";

describe("Blender CLI launcher", () => {
  it("uses a native Windows executable and keeps the staged script path in one argument", () => {
    const execPath = "C:\\Program Files\\Orbital Studio Beta\\Orbital Studio Beta.exe";
    const script = "C:\\Program Files\\Orbital Studio Beta\\resources\\cli\\dapi.js";
    const app = { packaged: true, appPath: "unused", execPath };
    expect(blenderCli(app, "win32", (file) => file === script)).toEqual({ executable: execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: "1" } });
    expect(blenderCli(app, "win32", () => false)).toBeNull();
    expect(blenderCli(app, "darwin", () => true)).toBeNull();
  });
});
