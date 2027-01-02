import { describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { auggie } from "../../../packages/desktop-host/src/acp-registry";

let userData: string;
vi.mock("electron", () => ({
  app: { getPath: () => userData },
}));
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

import { installAcpAgent, installedAcpAgents } from "./acp-installer";

describe("installAcpAgent", () => {
  it("installs the pinned Auggie package and persists its ACP launch settings", async () => {
    userData = await mkdtemp(join(tmpdir(), "orbital-acp-"));
    try {
      const dir = join(userData, "acp-agents", "auggie");
      const bin = join(dir, "node_modules", ".bin");
      await mkdir(bin, { recursive: true });
      await writeFile(join(bin, "auggie"), "", { mode: 0o755 });
      vi.mocked(spawn).mockImplementationOnce(() => {
        const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
        queueMicrotask(() => child.emit("close", 0));
        return child as ReturnType<typeof spawn>;
      });
      await installAcpAgent(auggie);
      expect(spawn).toHaveBeenCalledWith(expect.any(String), expect.arrayContaining(["@augmentcode/auggie@1.3.1"]), expect.objectContaining({ cwd: dir }));
      expect(await installedAcpAgents()).toMatchObject([{
        path: join(bin, "auggie"), args: ["--acp"], env: { AUGMENT_DISABLE_AUTO_UPDATE: "1" },
      }]);
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });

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
