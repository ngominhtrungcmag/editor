import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    getVersion: vi.fn(() => "0.216.4-beta.1"),
  },
}));

import { mcpUrlForCurrentApp } from "./mcp-install";

describe("channel-specific agent MCP URL", () => {
  it("uses Beta's isolated endpoint", () => {
    expect(mcpUrlForCurrentApp()).toBe("http://127.0.0.1:3275/mcp");
  });
});
