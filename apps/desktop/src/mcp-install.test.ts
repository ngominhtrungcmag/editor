import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    getVersion: vi.fn(() => "0.216.4-beta.1"),
  },
}));

import { mcpUrlForCurrentApp, reachesApp } from "./mcp-install";

describe("channel-specific agent MCP URL", () => {
  it("uses Beta's isolated endpoint", () => {
    expect(mcpUrlForCurrentApp()).toBe("http://127.0.0.1:3275/mcp");
  });
});

describe("whether a registered entry reaches this app", () => {
  const current = { url: "http://127.0.0.1:3275/mcp" };

  it("needs the command to still exist", () => {
    expect(reachesApp({ command: process.execPath, args: ["mcp"] }, current)).toBe(true);
    expect(reachesApp({ command: "/Applications/Gone.app/Contents/dapi", args: ["mcp"] }, current)).toBe(false);
    expect(reachesApp({ command: "cmd", args: ["/c", "C:\\Gone\\dapi.cmd", "mcp"] }, current)).toBe(false);
  });

  it("needs this channel's URL", () => {
    expect(reachesApp({ url: current.url }, current)).toBe(true);
    expect(reachesApp({ url: "http://127.0.0.1:3274/mcp" }, current)).toBe(false);
  });
});
