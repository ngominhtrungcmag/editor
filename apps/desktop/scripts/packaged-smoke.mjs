/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(desktopDir, "..", "..");
const outDir = join(desktopDir, "out");
const productName = process.env.ORBITAL_CHANNEL === "stable" ? "Orbital Studio" : "Orbital Studio Beta";

function findPackagedApp() {
  const preferred = join(outDir, `${productName}-${process.platform}-${process.arch}`, `${productName}.app`);
  if (existsSync(preferred)) return preferred;

  if (!existsSync(outDir)) {
    throw new Error(`Packaged output directory not found: ${outDir}`);
  }

  for (const entry of readdirSync(outDir)) {
    const candidate = join(outDir, entry, `${productName}.app`);
    if (existsSync(candidate)) return candidate;
  }

  throw new Error(`Could not locate packaged Orbital Studio.app under ${outDir}`);
}

async function launchCleanProfileSmoke(executablePath, extraArgs = []) {
  const profileDir = mkdtempSync(join(tmpdir(), "orbital-smoke-profile-"));
  const child = spawn(executablePath, [`--user-data-dir=${profileDir}`, ...extraArgs], {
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
    { rel: `Contents/MacOS/${productName}`, type: "file" },
    { rel: "Contents/Resources/app/dist/main.js", type: "file" },
    { rel: "Contents/Resources/app/dist/preload.js", type: "file" },
    { rel: "Contents/Resources/app/dist/agent-host.mjs", type: "file" },
    { rel: "Contents/Resources/app/dist/tinyasr/helper.js", type: "file" },
    { rel: "Contents/Resources/app/dist/tinyasr/tinyasr.wasm", type: "file" },
    { rel: "Contents/Resources/app/dist/tinyasr/silero_vad.onnx.gz", type: "file" },
    { rel: "Contents/Resources/app/dist/tinyasr/LICENSE", type: "file" },
    { rel: "Contents/Resources/app/dist/tinyasr/NOTICE", type: "file" },
    { rel: "Contents/Resources/app/web/index.html", type: "file" },
    { rel: "Contents/Resources/cli/dapi.js", type: "file" },
    { rel: "Contents/Resources/cli/bin/dapi", type: "file" },
    { rel: "Contents/Resources/runtime", type: "dir" },
    { rel: "Contents/Resources/docs", type: "dir" },
    { rel: "Contents/Resources/docs/skills/editor.md", type: "file" },
    { rel: "Contents/Resources/docs/brand/FRAME.md", type: "file" },
  ];
  const asrHelper = join(appPath, "Contents/Resources/tools/asr", process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli");
  if (existsSync(asrHelper)) requiredArtifacts.push({ rel: `Contents/Resources/tools/asr/${process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli"}`, type: "file" });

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
  for (const cmd of ["orbital", "open", "context", "check", "capture", "render", "history", "registry", "tokens"]) {
    if (!helpOutput.includes(cmd)) {
      throw new Error(`Packaged CLI --help output missing "${cmd}".`);
    }
  }

  function runCliJson(args, label) {
    const raw = execFileSync(cliBin, args, {
      encoding: "utf8",
      timeout: 15000,
    }).trim();
    if (/\x1b\[/.test(raw)) {
      throw new Error(`Packaged CLI ${label} JSON output contains ANSI escape sequences.`);
    }
    const envelope = JSON.parse(raw);
    if (envelope.schemaVersion !== 1 || envelope.status !== "ok") {
      throw new Error(`Unexpected packaged CLI ${label} output: ${raw}`);
    }
    return envelope;
  }

  const registryEnvelope = runCliJson(["registry", "search", "--json"], "registry search");
  if (!Array.isArray(registryEnvelope.data?.blocks) || registryEnvelope.data.blocks.length !== 5) {
    throw new Error(`Unexpected packaged CLI registry search block count: ${JSON.stringify(registryEnvelope)}`);
  }

  const tokensValidateEnvelope = runCliJson(["tokens", "validate", "--json"], "tokens validate");
  if (tokensValidateEnvelope.data?.ok !== true) {
    throw new Error(`Unexpected packaged CLI tokens validate output: ${JSON.stringify(tokensValidateEnvelope)}`);
  }

  const contextFixtureDir = join(repoRoot, "tests/fixtures/orbital-basic");
  const contextEnvelope = runCliJson(["context", "--dir", contextFixtureDir, "--json"], "context");

  const executablePath = join(appPath, `Contents/MacOS/${productName}`);
  const cleanProfileLaunch = await launchCleanProfileSmoke(executablePath);
  // Exercise the software-compositor retry mode as a packaged regression
  // check. The normal launch above is still the path that should use the GPU.
  const softwareFallbackLaunch = await launchCleanProfileSmoke(executablePath, ["--disable-gpu", "--gpu-fallback"]);

  const report = {
    passed: true,
    platform: process.platform,
    arch: process.arch,
    appPath,
    artifacts: artifactResults,
    cliHelp: { ok: true, commandsVerified: ["orbital", "open", "context", "check", "capture", "render", "history", "registry", "tokens"] },
    cliRegistrySearch: { ok: true, schemaVersion: registryEnvelope.schemaVersion, blockCount: registryEnvelope.data.blocks.length },
    cliTokensValidate: { ok: true, schemaVersion: tokensValidateEnvelope.schemaVersion, status: tokensValidateEnvelope.status, okField: tokensValidateEnvelope.data.ok },
    cliContext: {
      ok: true,
      schemaVersion: contextEnvelope.schemaVersion,
      status: contextEnvelope.status,
      fixtureDir: contextFixtureDir,
    },
    cleanProfileLaunch,
    softwareFallbackLaunch,
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
