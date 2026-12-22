import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const productName = process.env.ORBITAL_CHANNEL === "stable" ? "Orbital Studio" : "Orbital Studio Beta";
const appExecutable = join(
  process.cwd(),
  "out",
  `${productName}-${process.platform}-${process.arch}`,
  `${productName}.app`,
  "Contents",
  "MacOS",
  productName,
);

describe("packaged application launch", () => {
  it.skipIf(process.platform !== "darwin" || !existsSync(appExecutable))("stays alive with an isolated profile", async () => {
    const profileDir = mkdtempSync(join(tmpdir(), "orbital-launch-test-"));
    const child = spawn(appExecutable, [], {
      env: {
        ...process.env,
        HOME: profileDir,
        ORBITAL_USER_DATA_DIR: profileDir,
        ELECTRON_DISABLE_SECURITY_WARNINGS: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 2500);
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("exit", (code, signal) => {
          clearTimeout(timer);
          reject(new Error(`packaged app exited during startup code=${code} signal=${signal}`));
        });
      });
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (child.exitCode === null) child.kill("SIGKILL");
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});
