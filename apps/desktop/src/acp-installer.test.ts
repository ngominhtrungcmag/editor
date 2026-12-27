import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/orbital-acp-installer-test" },
}));

import { installAcpAgent } from "./acp-installer";

describe("installAcpAgent", () => {
  it("rejects an invalid registry id before touching the installer", async () => {
    await expect(installAcpAgent({
      id: "../escape",
      name: "Test agent",
      packageName: "valid-package",
      command: "agent",
    })).rejects.toThrow("Invalid ACP agent id");
  });

  it("rejects package and executable names that could escape the install contract", async () => {
    await expect(installAcpAgent({
      id: "test-agent",
      name: "Test agent",
      packageName: "file:///tmp/evil",
      command: "agent",
    })).rejects.toThrow("Invalid ACP package name");

    await expect(installAcpAgent({
      id: "test-agent",
      name: "Test agent",
      packageName: "valid-package",
      command: "../agent",
    })).rejects.toThrow("Invalid ACP executable name");
  });
});
