/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFile, execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parse as parseYaml } from "yaml";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { tauriTransport } from "../../apps/desktop-tauri2/sidecar/cli-transport.ts";

const exec = promisify(execFile);
const identifier = "studio.diffusion.orbital.tauri2";
const colors = [[237, 32, 170], [37, 217, 229]];
const safeLogs = new Set([
  "orbital-smoke: export slow initializing encoder",
  "orbital-smoke: export slow starting output",
  "orbital-smoke: export slow preparing frame",
  "orbital-smoke: export slow drawing frame",
  "orbital-smoke: export slow encoding frame",
  "orbital-smoke: export slow advancing audio",
  "orbital-smoke: export slow encoding audio",
  "orbital-smoke: export slow finalizing output",

  "orbital-smoke: export starting output",
  "orbital-smoke: export preparing frame",
  "orbital-smoke: export drawing frame",
  "orbital-smoke: export encoding frame",
  "orbital-smoke: export advancing audio",
  "orbital-smoke: export encoding audio",
  "orbital-smoke: export finalizing output",

  "orbital-smoke: export failed while initializing encoder",
  "orbital-smoke: export failed while starting output",
  "orbital-smoke: export failed while preparing frame",
  "orbital-smoke: export failed while drawing frame",
  "orbital-smoke: export failed while encoding frame",
  "orbital-smoke: export failed while advancing audio",
  "orbital-smoke: export failed while encoding audio",
  "orbital-smoke: export failed while finalizing output",
  "orbital-smoke: export encoder error type TypeError",
  "orbital-smoke: export encoder error type EncodingError",
  "orbital-smoke: export encoder error type NotSupportedError",
  "orbital-smoke: export encoder error type InvalidStateError",
  "orbital-smoke: export encoder error type SecurityError",
  "orbital-smoke: export encoder error type OperationError",
  "orbital-smoke: export encoder error type Error",

  "orbital-smoke: export creating capture",
  "orbital-smoke: export setting up encoder",
  "orbital-smoke: export encoder returned",
  "orbital-smoke: export encoder succeeded",
  "orbital-smoke: export audio setup unavailable",
  "orbital-smoke: export codec or encoder rejected settings",
  "orbital-smoke: export offline audio context unavailable",
  "orbital-smoke: export output transfer rejected",
  "orbital-smoke: export HTML paint failed",
  "orbital-smoke: export invalid renderer state",
  "orbital-smoke: export renderer API unsupported",
  "orbital-smoke: export unexpected renderer error",

  "orbital-smoke: fixture ready",
  "orbital-smoke: fixture started",
  "orbital-smoke: dashboard New project control visible",
  "orbital-smoke: open dashboard failed (New project control is not visible)",
  "orbital-smoke: draft created",
  "orbital-smoke: draft document active",
  "orbital-smoke: requesting Import Media",
  "orbital-smoke: synthetic manifest persisted",
  "orbital-smoke: editor mounted scene",
  "orbital-smoke: wait for smoke runner failed (startup signal unavailable)",
  "orbital-smoke: create draft failed (native request rejected)",
  "orbital-smoke: switch to draft failed (native handoff rejected)",
  "orbital-smoke: read draft failed (native request rejected)",
  "orbital-smoke: wait for active editor failed (synthetic scene did not mount)",
  "orbital-smoke: import synthetic audio failed (native import or audio probe rejected)",
  "orbital-smoke: persist asset manifest failed (asset library write rejected)",
  "orbital-smoke: edit starter JSX failed (source edit rejected or skipped)",
  "orbital-smoke: load fixture failed (module initialization rejected)",
  "orbital-smoke: run fixture failed (diagnostics unavailable)",
  "orbital-smoke: verify 4K HTML paint failed (unexpected preview pixels)",
  "orbital-smoke: verify HTML paint recovery failed (unexpected preview pixels)",
  "orbital-smoke: verify HTML paint image retry failed (unexpected pixels or error)",
  "orbital-smoke: verify offline audio stream failed (unexpected channel samples)",
  "orbital-smoke: verify offline audio stream failed (first chunk)",
  "orbital-smoke: verify offline audio stream failed (subsequent chunks)",
  "orbital-smoke: verify offline audio stream failed (tail)",
  "orbital-smoke: verify offline audio stream failed (silent channel)",
  "orbital-smoke: verify offline audio stream failed (mono source missing)",
  "orbital-smoke: verify offline audio stream failed (unexpected pause boundary)",
  "orbital-smoke: editor synthetic compile failed",
  "orbital-smoke: editor synthetic scene mount failed",
  "orbital-smoke: editor synthetic project load failed",
  "orbital-boot: HTML script",
  "orbital-boot: module started",
  "orbital-boot: desktop bridge ready",
  "orbital-boot: app module loaded",
  "orbital-boot: module initialization failed",
  "Renderer warning",
  "Renderer error"
]);
const stop = new AbortController();
const deadline = AbortSignal.any([stop.signal, AbortSignal.timeout(330_000)]);
const interrupt = () => stop.abort(new Error("Interrupted."));

class SmokeFailure extends Error {}

function requireThat(value, message) {
  if (!value) throw new SmokeFailure(message);
}

function plist(app, key) {
  return execFileSync("/usr/bin/plutil", [
    "-extract", key, "raw", join(app, "Contents", "Info.plist"),
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
}

async function until(label, attempt, signal = deadline) {
  while (!signal.aborted) {
    const result = await attempt();
    if (result) return result;
    await delay(300, undefined, { signal }).catch(() => {});
  }
  throw new SmokeFailure(`Timed out waiting for ${label}.`);
}

async function outputPath(path, directory) {
  requireThat(typeof path === "string", "MCP did not return a media file.");
  const actual = await realpath(path);
  const folder = dirname(actual);
  requireThat(path === actual && dirname(folder) === directory && basename(folder).startsWith("orbital-dapi-") &&
    (await stat(actual)).isFile(), "MCP media was written outside the isolated directory.");
  return actual;
}

async function ffmpeg(path, args) {
  try {
    const { stdout } = await exec("ffmpeg", [
      "-v", "error", "-nostdin", "-i", path, ...args, "pipe:1",
    ], { encoding: "buffer", signal: deadline, timeout: 10_000, maxBuffer: 512 * 1024 });
    return stdout;
  } catch (error) {
    const stderr = error.stderr?.toString() ?? "";
    const reason = /matches no streams|does not contain any stream/i.test(stderr) ? "expected stream missing"
      : /invalid data|moov atom not found/i.test(stderr) ? "invalid media container"
      : /decoder|decoding/i.test(stderr) ? "decode failed"
      : error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "decoded output exceeded the test buffer"
      : error.killed ? "decoder timed out"
      : "decoder exited unsuccessfully";
    throw new SmokeFailure(`ffmpeg rejected the synthetic media (${reason}).`);
  }
}

async function decode(path, width, height) {
  const pixels = await ffmpeg(path, [
    "-map", "0:v:0", "-vf", `scale=${width}:${height}`, "-frames:v", "1", "-threads", "1",
    "-pix_fmt", "rgb24", "-f", "rawvideo",
  ]);
  requireThat(pixels.length === width * height * 3, "Media did not decode to a complete frame.");
  return pixels;
}

function matches(pixels, offset, color) {
  return color.every((value, channel) => Math.abs(pixels[offset + channel] - value) <= 28);
}

async function inspectFrame(path, label) {
  const pixels = await decode(path, 160, 96);
  for (const [index, color] of colors.entries()) {
    const left = 20 + index * 80;
    let count = 0;
    for (let y = 30; y < 66; y++) {
      for (let x = left; x < left + 40; x++) {
        if (matches(pixels, (y * 160 + x) * 3, color)) count++;
      }
    }
    requireThat(count >= 1200, `${label} is missing HTML paint color ${index + 1}.`);
  }
}

async function inspectScreenshot(path) {
  const pixels = await decode(path, 480, 300);
  for (const [index, color] of colors.entries()) {
    let count = 0;
    for (let offset = 0; offset < pixels.length; offset += 3) {
      if (matches(pixels, offset, color)) count++;
    }
    requireThat(count >= 24, `Window screenshot is missing realtime HTML paint color ${index + 1} (matched ${count} pixels).`);
  }
}

async function smoke(bootOnly, app) {
  const profile = bootOnly ? identifier : `${identifier}.smoke`;
  requireThat(plist(app, "CFBundleIdentifier") === profile, "The bundle has the wrong application identifier.");
  if (!bootOnly) {
    const auth = await exec("/usr/bin/plutil", [
      "-extract", "CFBundleURLTypes", "xml1", "-o", "-", join(app, "Contents", "Info.plist"),
    ], { timeout: 5000 }).then(() => true, () => false);
    requireThat(!auth, "The smoke bundle must have no registered authentication callback.");
    await exec("ffmpeg", ["-version"], { timeout: 5000 }).catch(() => { throw new SmokeFailure("ffmpeg is required on PATH."); });
  }
  const binary = plist(app, "CFBundleExecutable");
  requireThat(/^[a-zA-Z0-9_-]+$/.test(binary), "Invalid bundled executable name.");

  const sandbox = await mkdtemp(join(await realpath(tmpdir()), "orbital-tauri2-smoke-"));
  const home = join(sandbox, "home");
  const temp = join(sandbox, "media");
  const data = join(home, "Library/Application Support", profile);
  const discovery = join(data, "mcp/endpoint.json");
  const client = new Client({ name: "orbital-packaged-smoke", version: "1" });
  let child;
  let exited;
  let exitStatus;
  let rendererTail = [];
  let refreshLogs;
  let probeStatus;
  let exportStarted;
  let step = "launch packaged app";
  try {
    await Promise.all([mkdir(home, { mode: 0o700 }), mkdir(temp, { mode: 0o700 })]);
    child = spawn(join(app, "Contents", "MacOS", binary), [], {
      cwd: sandbox,
      env: { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: temp, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
      stdio: "ignore",
    });
    exited = new Promise((done) => {
      child.on("error", () => { exitStatus = { code: null, signal: null }; done(exitStatus); });
      child.once("close", (code, signal) => { exitStatus = { code, signal }; done(exitStatus); });
    });
    step = "wait for MCP and renderer bootstrap";
    const bootDeadline = AbortSignal.any([deadline, AbortSignal.timeout(75_000)]);
    await until("isolated MCP discovery", async () => {
      requireThat(!exitStatus, "The packaged app exited during startup.");
      return stat(discovery).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }, bootDeadline);
    await client.connect(tauriTransport(discovery), { signal: bootDeadline, timeout: 5000 });

    const call = async (name, args = {}, polling = false) => {
      const result = await client.callTool({ name, arguments: args }, undefined, {
        signal: deadline, timeout: name === "export" ? 200_000 : polling ? 3500 : 36_000,
      });
      if (result.isError) {
        // Classify known errors without exposing response text, paths, or source.
        const message = result.content?.find(({ type }) => type === "text")?.text;
        const reason = typeof message === "string" && message.startsWith("No project open") ? "editor session unavailable"
          : name === "probe" && message === "Could not resolve media src: smoke.wav" ? "synthetic asset missing from the editor library"
          : typeof message === "string" && message.startsWith("Failed to materialize file:") ? "native transfer did not attach the file"
          : message === "The editor document changed before replying." ? "editor document changed"
          : typeof message === "string" && /^(Cannot encode|This browser cannot encode) AVC at \d+×\d+\./.test(message) ? "AVC format or dimensions unavailable in WKWebView"
          : message === "Audio export requires shared buffers in an isolated renderer" ? "audio worklet requested shared buffers"
          : typeof message === "string" && /^Synthetic export (TypeError|EncodingError|NotSupportedError|InvalidStateError|SecurityError|OperationError|Error) while (initializing encoder|starting output|preparing frame|drawing frame|encoding frame|advancing audio|encoding audio|finalizing output)$/.test(message) ? message
          : message === "The editor did not reply in time." ? "native IPC timed out waiting for the editor"
          : message === "The media transfer expired." ? "native media transfer expired"
          : message === "Invalid media data." ? "sidecar could not decode media bytes"
          : message === "Export canceled in the app" ? "renderer canceled the export"
          : message === "Invalid export media." ? "the sidecar rejected the encoded MP4"
          : message === "HTML paint could not be exported." ? "HTML paint rasterization failed"
          : "tool returned an error";
        throw new SmokeFailure(`MCP ${name} failed (${reason}).`);
      }
      requireThat(result.structuredContent, `Packaged MCP tool ${name} returned no structured result.`);
      return result.structuredContent;
    };
    const logs = async () => {
      const result = await call("logs", { tail: 60 }, true).catch(() => null);
      if (Array.isArray(result?.entries)) {
        rendererTail = result.entries.filter(({ message }) => safeLogs.has(message)).slice(-12);
      }
      return result;
    };
    refreshLogs = logs;
    await until("renderer bootstrap", async () => {
      requireThat(!exitStatus, "The packaged app exited before the renderer became ready.");
      const entries = (await logs())?.entries ?? [];
      requireThat(!entries.some(({ message }) => message === "orbital-boot: module initialization failed"), "The packaged renderer failed to boot.");
      return entries.some(({ message }) => message === "orbital-boot: app module loaded");
    }, bootDeadline);
    requireThat((await call("window")).visible, "The packaged editor window is not visible.");
    console.log("Packaged renderer and MCP ready.");

    if (bootOnly) {
      step = "verify production dashboard";
      requireThat((await call("context")).projectDir === null, "The production boot opened an unexpected project.");
    } else {
      step = "create, import, and edit the temporary project";
      console.log("When prompted in the Smoke window, choose Import Media for the generated audio.");
      await writeFile(join(data, ".smoke-start"), "", { flag: "wx", mode: 0o600 });
      await until("fixture completion", async () => {
        requireThat(!exitStatus, "The packaged app exited during fixture setup.");
        const entries = (await logs())?.entries ?? [];
        const failure = entries.find(({ level, message }) => level === "error" &&
          message.startsWith("orbital-smoke: ") && safeLogs.has(message));
        if (failure) throw new SmokeFailure(failure.message.slice("orbital-smoke: ".length));
        return entries.some(({ message }) => message === "orbital-smoke: fixture ready");
      }, AbortSignal.any([deadline, AbortSignal.timeout(45_000)]));
      const { projectDir } = await call("context");
      requireThat(typeof projectDir === "string" && dirname(projectDir) === join(data, "Drafts") &&
        /^[a-f0-9]{32}$/.test(basename(projectDir)) && await realpath(projectDir) === projectDir, "The editor did not create an isolated draft.");
      const source = await readFile(join(projectDir, "index.tsx"), "utf8");
      requireThat(source.includes("#24364a") && source.includes("<htmlPaint>"), "Native JSX edit did not persist.");
      const manifest = parseYaml(await readFile(join(projectDir, "assets.yml"), "utf8"));
      const asset = manifest?.assets?.find?.(({ path }) => path === "smoke.wav");
      requireThat(asset?.type === "AUDIO" && /^assets\/[a-f0-9-]{36}\.wav$/.test(asset.source) && asset.stat?.size === 16_044,
        "The asset manifest has no smoke.wav record bound to the imported synthetic WAV.");
      const mediaPath = join(projectDir, asset.source);
      requireThat(await realpath(mediaPath) === mediaPath && (await stat(mediaPath)).size === 16_044,
        "The imported synthetic WAV was missing from the draft.");

      step = "reopen the project";
      console.log("Choose Trust and Run in the Smoke window to reopen the generated draft.");
      const reopened = await call("open", { dir: projectDir });
      requireThat(reopened.dir === projectDir && reopened.id === basename(projectDir), "Reopen returned the wrong project.");
      await until("reopened editor and imported audio", async () => {
        requireThat(!exitStatus, "The packaged app exited during reopen.");
        // The main document becomes ready before the editor has mounted the asset library.
        await logs();
        try {
          const media = await call("probe", { path: "smoke.wav" }, true);
          const path = media.path === "smoke.wav";
          const size = media.size === 16_044;
          const audio = Array.isArray(media.tracks) &&
            media.tracks.some(({ type, sampleRate }) => type === "audio" && sampleRate === 8000);
          probeStatus = `expected name=${path}, WAV byte count=${size}, 8 kHz audio track=${audio}`;
          return path && size && audio;
        } catch (error) {
          probeStatus = error instanceof SmokeFailure ? error.message : "MCP probe did not reply";
          return false;
        }
      }, AbortSignal.any([deadline, AbortSignal.timeout(15_000)]));
      probeStatus = undefined;
      requireThat((await call("context")).projectDir === projectDir, "The editor lost the reopened project.");
      console.log("Project creation, persisted edit, reopen, and audio import passed.");

      step = "focus the reopened editor";
      requireThat((await call("window", { visible: true })).visible, "The reopened editor is not visible.");

      step = "verify offline HTML paint capture";
      const { images } = await call("capture", { id: "scene", times: ["0.25"], separate: true });
      requireThat(images?.length === 1, "MCP did not capture exactly one frame.");
      await inspectFrame(await outputPath(images[0].path, temp), "Captured frame");

      step = "verify encoded HTML paint pixels";
      exportStarted = performance.now();
      const video = await call("export", { id: "scene" });
      console.log(`MCP export returned in ${Math.round((performance.now() - exportStarted) / 1000)} seconds.`);
      exportStarted = undefined;
      const exportEntries = (await logs())?.entries ?? [];
      for (const { message } of exportEntries) {
        if (safeLogs.has(message) && message.startsWith("orbital-smoke: export slow ")) {
          console.log(`Export spent at least one second ${message.slice("orbital-smoke: export slow ".length)}.`);
        }
      }
      const dimensions = video.width === 160 && video.height === 96;
      const duration = typeof video.duration === "number" && video.duration > 0 && video.duration <= 1;
      requireThat(dimensions && duration && video.size > 0,
        `Unexpected synthetic export metadata (dimensions=${dimensions}, duration=${duration}, nonempty=${video.size > 0}).`);
      step = "verify encoded MP4 location";
      const videoPath = await outputPath(video.path, temp);
      step = "verify encoded HTML paint pixels";
      await inspectFrame(videoPath, "Exported frame");
      step = "verify encoded synthetic tone";
      const pcm = await ffmpeg(videoPath, ["-map", "0:a:0", "-t", "1", "-ar", "8000", "-ac", "1", "-f", "s16le"]);
      let audible = false;
      for (let offset = 0; offset + 1 < pcm.length; offset += 2) {
        if (Math.abs(pcm.readInt16LE(offset)) > 512) {
          audible = true;
          break;
        }
      }
      requireThat(audible, "The encoded MP4 does not contain the synthetic audio tone.");

      step = "verify editor screenshot and realtime HTML paint";
      await delay(750, undefined, { signal: deadline });
      console.log("Choose Share Screenshot in the Smoke window to capture the realtime preview.");
      const shot = await call("screenshot");
      requireThat(shot.width > 0 && shot.height > 0, "The editor screenshot is empty.");
      await inspectScreenshot(await outputPath(shot.path, temp));
      console.log("Offline capture, MP4 pixels, and realtime screenshot pixels passed.");
    }

    step = "quit the packaged app";
    console.log("Click the red button and verify the window hides while the app stays in the Dock.");
    console.log("Click the app's Dock icon and verify the same window reopens.");
    console.log("Press Command–Q in the Smoke window to verify clean shutdown.");
    const closed = await Promise.race([
      exited,
      delay(25_000, null, { signal: deadline, ref: false }).catch(() => null),
    ]);
    requireThat(closed?.code === 0 && !closed.signal, "The test window did not shut down cleanly.");
    console.log("Clean app shutdown passed.");
  } catch (error) {
    await refreshLogs?.().catch(() => {});
    if (exportStarted !== undefined) console.error(`MCP export failed after ${Math.round((performance.now() - exportStarted) / 1000)} seconds.`);
    if (probeStatus) console.error(`Last synthetic audio probe: ${probeStatus}`);
    if (rendererTail.length) {
      console.error("Recent renderer diagnostics");
      for (const { message } of rendererTail) console.error(`  ${message}`);
    }
    // The caller prints only the stage and fixed messages, never subprocess output.
    throw new SmokeFailure(`${step} failed`, { cause: error });
  } finally {
    await client.close();
    if (child && !exitStatus) {
      child.kill("SIGTERM");
      await Promise.race([exited, delay(1500, undefined, { ref: false })]);
      if (!exitStatus) child.kill("SIGKILL");
      await exited;
    }
    await rm(sandbox, { recursive: true, force: true });
  }
}

const [mode, override, ...extra] = process.argv.slice(2);
const bootOnly = mode === "--boot-only";
try {
  requireThat(process.platform === "darwin" && (!mode || bootOnly || mode === "--app") &&
    !extra.length && (!override || override.endsWith(".app")) && (mode !== "--app" || override),
  "Usage on macOS with Node 22.18 or newer: node scripts/tauri2/smoke.mjs [--app path.app | --boot-only [path.app]]");
  const relative = bootOnly
    ? "target/release/bundle/macos/Orbital Studio Tauri 2.app"
    : "target/smoke/release/bundle/macos/Orbital Studio Tauri 2 Smoke.app";
  const app = override ? resolve(override) : fileURLToPath(new URL(`../../apps/desktop-tauri2/${relative}`, import.meta.url));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  await smoke(bootOnly, app);
} catch (error) {
  const summary = error instanceof SmokeFailure ? error.message : "could not inspect the bundle or prepare isolated data";
  const detail = error.cause instanceof SmokeFailure ? ` (${error.cause.message})` : "";
  console.error(`Tauri 2 packaged smoke: ${summary}${detail}`);
  process.exitCode = 1;
} finally {
  process.removeListener("SIGINT", interrupt);
  process.removeListener("SIGTERM", interrupt);
}
