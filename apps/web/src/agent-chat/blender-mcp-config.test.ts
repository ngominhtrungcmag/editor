import { describe, expect, it } from "vitest";

import { blenderMcpConfig } from "./blender-mcp-config";

describe("Blender MCP client configuration", () => {
  it("uses the desktop CLI alias and pins a read-only Blender session", () => {
    expect(JSON.parse(blenderMcpConfig({ pid: " 01234 " })!)).toEqual({
      mcpServers: {
        "blender-review": { command: "dapi", args: ["blender", "mcp", "--pid", "1234"] },
      },
    });
  });

  it("emits the edit flag only for opt-in and keeps paths as individual values", () => {
    const command = "/Applications/Orbital Studio Beta.app/Contents/Resources/cli/bin/dapi";
    const mcpBin = String.raw`C:\Program Files\rust-blender-mcp.exe`;
    expect(JSON.parse(blenderMcpConfig({ pid: "123", edit: true, command, mcpBin })!).mcpServers["blender-review"]).toEqual({
      command,
      args: ["blender", "mcp", "--pid", "123", "--edit", "--mcp-bin", mcpBin],
    });
  });

  it.each(["", "0", "-3", "3.1", "1e3", "4294967296", "123 --edit"])("rejects invalid PID %s", (pid) => {
    expect(blenderMcpConfig({ pid })).toBeUndefined();
  });
});
