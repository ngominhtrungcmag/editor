import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { channelFromVersion } from "./channel";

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
  it.skipIf(process.platform !== "darwin" || !existsSync(appExecutable))("keeps the Electron framework version links inside the bundle", () => {
    const framework = join(appExecutable, "..", "..", "Frameworks", "Electron Framework.framework");
    const current = join(framework, "Versions", "Current");
    expect(readlinkSync(current)).toBe("A");
    expect(readlinkSync(join(framework, "Resources"))).toBe("Versions/Current/Resources");
    expect(realpathSync(join(framework, "Electron Framework"))).toBe(join(realpathSync(framework), "Versions/A/Electron Framework"));
    const runtime = join(appExecutable, "..", "..", "Resources", "runtime", "node_modules");
    expect(realpathSync(join(runtime, ".bin", "esbuild"))).toBe(join(realpathSync(runtime), "esbuild/bin/esbuild"));
  });

  it.skipIf(process.platform !== "darwin" || !existsSync(appExecutable))("ships the project file type in the intended channel", () => {
    const contents = join(appExecutable, "..", "..");
    const manifest = JSON.parse(readFileSync(join(contents, "Resources/app/package.json"), "utf8"));
    const channel = process.env.ORBITAL_CHANNEL === "stable" ? "stable" : "beta";
    expect(channelFromVersion(manifest.version)).toBe(channel);
    const info = readFileSync(join(contents, "Info.plist"), "utf8");
    const iconResource = channel === "stable" ? "orbital-studio.icns" : "orbital-studio-beta.icns";
    expect(info).toContain(`<string>studio.diffusion.editor${channel === "beta" ? ".beta" : ""}</string>`);
    expect(info).toContain("<key>CFBundleDocumentTypes</key>");
    expect(info).toContain("<key>UTExportedTypeDeclarations</key>");
    expect(info).toContain("<string>orbital</string>");
    expect(info).toContain("<key>LSHandlerRank</key>");
    expect(info).toContain("<string>Owner</string>");
    expect(info).toContain("<key>CFBundleTypeIconFile</key>");
    expect(info).toContain("<key>UTTypeIconFile</key>");
    expect(info).toContain(`<string>${iconResource}</string>`);
    expect(existsSync(join(contents, "Resources", iconResource))).toBe(true);
  });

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
