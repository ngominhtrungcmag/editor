/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(desktopDir, "out");

function findPackagedApp() {
  const preferred = join(outDir, `Orbital Studio-${process.platform}-${process.arch}`, "Orbital Studio.app");
  if (existsSync(preferred)) return preferred;

  if (!existsSync(outDir)) {
    throw new Error(`Packaged output directory not found: ${outDir}`);
  }

  for (const entry of readdirSync(outDir)) {
    const candidate = join(outDir, entry, "Orbital Studio.app");
    if (existsSync(candidate)) return candidate;
  }

  throw new Error(`Could not locate packaged Orbital Studio.app under ${outDir}`);
}

async function launchCleanProfileSmoke(executablePath) {
  const profileDir = mkdtempSync(join(tmpdir(), "orbital-smoke-profile-"));
  const child = spawn(executablePath, [`--user-data-dir=${profileDir}`], {
    env: {
      ...process.env,
      HOME: profileDir,
      ORBITAL_USER_DATA_DIR: profileDir,
      ELECTRON_DISABLE_SECURITY_WARNINGS: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr?.on("data", (chunk) => { stderr += chunk.toString(); });

  const waitForExit = (timeoutMs) =>
    new Promise((resolveExit) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolveExit({ exited: true, code: child.exitCode, signal: child.signalCode });
        return;
      }
      const timer = setTimeout(() => {
        child.removeListener("exit", onExit);
        resolveExit({ exited: false, code: null, signal: null });
      }, timeoutMs);
      const onExit = (code, signal) => {
        clearTimeout(timer);
        resolveExit({ exited: true, code, signal });
      };
      child.once("exit", onExit);
    });

  try {
    const initial = await waitForExit(5000);
    if (initial.exited && initial.code !== 0) {
      throw new Error(
        `Clean-profile launch exited prematurely with code=${initial.code} signal=${initial.signal}: ${stderr.trim()}`,
      );
    }

    if (!initial.exited) {
      child.kill("SIGTERM");
      const termResult = await waitForExit(1500);
      if (!termResult.exited) {
        child.kill("SIGKILL");
        await waitForExit(1500);
      }
    }

    return {
      ok: true,
      stayedAliveMs: initial.exited ? 0 : 5000,
      cleanExit: true,
      stdoutBytes: stdout.length,
      stderrBytes: stderr.length,
    };
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await waitForExit(1000);
    }
    rmSync(profileDir, { recursive: true, force: true });
  }
}

async function main() {
  const appPath = findPackagedApp();
  const requiredArtifacts = [
    { rel: "Contents/MacOS/Orbital Studio", type: "file" },
    { rel: "Contents/Resources/app/dist/main.js", type: "file" },
    { rel: "Contents/Resources/app/dist/preload.js", type: "file" },
    { rel: "Contents/Resources/app/dist/agent-host.mjs", type: "file" },
    { rel: "Contents/Resources/app/web/index.html", type: "file" },
    { rel: "Contents/Resources/cli/dapi.js", type: "file" },
    { rel: "Contents/Resources/cli/bin/dapi", type: "file" },
    { rel: "Contents/Resources/runtime", type: "dir" },
    { rel: "Contents/Resources/docs", type: "dir" },
    { rel: "Contents/Resources/docs/skills/editor.md", type: "file" },
    { rel: "Contents/Resources/docs/brand/FRAME.md", type: "file" },
  ];

  const artifactResults = requiredArtifacts.map((item) => {
    const fullPath = join(appPath, item.rel);
    const exists = existsSync(fullPath);
    const validType = exists
      ? item.type === "dir"
        ? statSync(fullPath).isDirectory()
        : statSync(fullPath).isFile()
      : false;
    if (!validType) {
      throw new Error(`Missing or invalid packaged artifact: ${fullPath}`);
    }
    return { path: item.rel, ok: true };
  });

  const cliBin = join(appPath, "Contents/Resources/cli/bin/dapi");
  const helpOutput = execFileSync(cliBin, ["--help"], {
    encoding: "utf8",
    timeout: 15000,
  });
  for (const cmd of ["orbital", "open", "context", "check", "capture", "render", "history", "registry"]) {
    if (!helpOutput.includes(cmd)) {
      throw new Error(`Packaged CLI --help output missing "${cmd}".`);
    }
  }

  const registryRaw = execFileSync(cliBin, ["registry", "search", "--json"], {
    encoding: "utf8",
    timeout: 15000,
  }).trim();
  if (/\x1b\[/.test(registryRaw)) {
    throw new Error("Packaged CLI JSON output contains ANSI escape sequences.");
  }
  const registryEnvelope = JSON.parse(registryRaw);
  if (
    registryEnvelope.schemaVersion !== 1
    || registryEnvelope.status !== "ok"
    || !Array.isArray(registryEnvelope.data?.blocks)
    || registryEnvelope.data.blocks.length !== 5
  ) {
    throw new Error(`Unexpected packaged CLI registry search output: ${registryRaw}`);
  }

  const cleanProfileLaunch = await launchCleanProfileSmoke(join(appPath, "Contents/MacOS/Orbital Studio"));

  const report = {
    passed: true,
    platform: process.platform,
    arch: process.arch,
    appPath,
    artifacts: artifactResults,
    cliHelp: { ok: true, commandsVerified: ["orbital", "open", "context", "check", "capture", "render", "history", "registry"] },
    cliRegistrySearch: { ok: true, schemaVersion: registryEnvelope.schemaVersion, blockCount: registryEnvelope.data.blocks.length },
    cleanProfileLaunch,
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
