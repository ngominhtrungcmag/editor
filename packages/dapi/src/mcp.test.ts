import { describe, expect, it } from "vitest";
import { MCP_BETA_PORT, MCP_PORT, MCP_URL, mcpUrl } from "./mcp";

describe("MCP channel URL configuration", () => {
  it("keeps the stable endpoint at 3274", () => {
    expect(MCP_PORT).toBe(3274);
    expect(MCP_URL).toBe("http://127.0.0.1:3274/mcp");
  });

  it("builds the beta endpoint at 3275", () => {
    expect(MCP_BETA_PORT).toBe(3275);
    expect(mcpUrl(MCP_BETA_PORT)).toBe("http://127.0.0.1:3275/mcp");
  });

  it.each([0, -1, 65_536, 1.5])("rejects invalid port %s", (port) => {
    expect(() => mcpUrl(port)).toThrow(RangeError);
  });
});
