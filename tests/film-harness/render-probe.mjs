/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Node 22+, ffmpeg for the standalone checks. Build the desktop web entry with
// VITE_SUPABASE_URL=http://127.0.0.1:9 VITE_SUPABASE_ANON_KEY=x VITE_API_URL=http://127.0.0.1:9
// npm run build:desktop -w @orbital/web, then run this file. Import
// launchRenderProbe() for benchmarks: await call(tool, args), then close().
// restart() relaunches the same private profile; close() removes it. patchMain
// changes only the bundled test copy and receives its private directory.
// A standalone run accepts an output directory for PNGs to inspect afterwards.

import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
import electron from "electron";

const root = fileURLToPath(new URL("../..", import.meta.url));
const desktop = join(root, "apps/desktop");
const tempRoot = "/tmp/orbital-film-render";
const sessionKey = "sb-127-auth-token";
const session = { access_token: "probe", refresh_token: "probe", expires_at: 4_000_000_000, user: { id: "00000000-0000-4000-8000-000000000001", email: "render-probe@example.invalid" } };

function replaceOnce(source, pattern, replacement) {
  const result = source.replace(pattern, replacement);
  if (result === source) throw new Error(`Could not patch isolated app: ${pattern}`);
  return result;
}

async function ensureFree(port) {
  const server = createServer();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  await new Promise((done, fail) => server.close((error) => error ? fail(error) : done()));
}

async function connect(page) {
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", fail, { once: true });
  });
  const pending = new Map();
  let next = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    const callback = pending.get(message.id);
    if (callback) {
      pending.delete(message.id);
      callback(message);
    }
  });
  socket.addEventListener("close", () => {
    for (const callback of pending.values()) callback({ error: { message: "CDP page closed" } });
    pending.clear();
  });
  const send = (method, params) => new Promise((done, fail) => {
    const id = ++next;
    pending.set(id, (message) => message.error ? fail(new Error(message.error.message)) : done(message.result));
    socket.send(JSON.stringify({ id, method, params }));
  });
  return {
    send,
    async evaluate(expression) {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },
    close: () => socket.close(),
  };
}

export async function launchRenderProbe({ mcpPort = 3401, debugPort = 9481, patchMain } = {}) {
  for (const port of [mcpPort, debugPort]) assert(Number.isInteger(port) && port > 1024 && port < 65536 && port !== 3274 && port !== 3275);
  assert.notEqual(mcpPort, debugPort);
  await Promise.all([ensureFree(mcpPort), ensureFree(debugPort)]);
  await mkdir(tempRoot, { recursive: true, mode: 0o700 });
  const dir = await realpath(await mkdtemp(join(tempRoot, "probe-")));
  const app = join(dir, "app");
  const home = join(dir, "home");
  const tmp = join(dir, "tmp");
  const profile = join(home, "profile");
  const dist = join(app, "dist");
  let child, exited, cdp;
  let logs = "";
  async function stopApp() {
    cdp?.close();
    cdp = undefined;
    if (child?.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timeout = AbortSignal.timeout(5_000);
      await once(child, "exit", { signal: timeout }).catch((error) => {
        if (error.name !== "AbortError") throw error;
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      });
    }
    await exited;
  }
  async function close() {
    await stopApp();
    await rm(dir, { recursive: true, force: true });
  }
  const pageUrl = pathToFileURL(join(app, "web/index.html")).href;
  async function pages() {
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json()).catch(() => []);
    return targets.filter((entry) => entry.url.startsWith(pageUrl));
  }
  async function startApp() {
    logs = "";
    child = spawn(electron, [app, "--use-mock-keychain", `--remote-debugging-port=${debugPort}`, "--remote-debugging-address=127.0.0.1"], {
      cwd: app, env: { ...process.env, ORBITAL_USER_DATA_DIR: profile, HOME: home, TMPDIR: tmp }, stdio: ["ignore", "pipe", "pipe"],
    });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { logs = (logs + chunk).slice(-16_384); });
    exited = new Promise((done) => { child.once("exit", done); child.once("error", done); });
    const stop = Date.now() + 30_000;
    while (Date.now() < stop && child.exitCode === null) {
      const [page] = await pages();
      if (page) {
        cdp = await connect(page);
        break;
      }
      await delay(100);
    }
    assert(cdp, "Isolated Electron did not load the packaged editor");
    await cdp.send("Page.enable");
    const signedIn = `localStorage.getItem(${JSON.stringify(sessionKey)}) !== null`;
    if (!await cdp.evaluate(signedIn).catch(() => false)) {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `if (location.protocol === "file:") localStorage.setItem(${JSON.stringify(sessionKey)}, ${JSON.stringify(JSON.stringify(session))});`,
      });
      await cdp.send("Page.reload");
    }
    while (Date.now() < stop && child.exitCode === null) {
      if (await cdp.evaluate(`typeof window.renderProbe === "function" && document.readyState === "complete" && (document.body?.innerText.includes("Projects") || location.hash.startsWith("#/projects/"))`).catch(() => false)) return;
      await delay(100);
    }
    throw new Error("Isolated renderer did not reach the dashboard or editor");
  }
  try {
    await Promise.all([mkdir(app), mkdir(home), mkdir(tmp, { mode: 0o700 })]);
    await cp(join(desktop, "dist"), dist, { recursive: true }).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    await Promise.all([
      cp(join(desktop, "web"), join(app, "web"), { recursive: true }),
      cp(join(desktop, "assets"), join(app, "assets"), { recursive: true }),
      cp(join(desktop, "package.json"), join(app, "package.json")),
      symlink(join(root, "node_modules"), join(app, "node_modules"), "dir"),
      build({ absWorkingDir: desktop, entryPoints: ["src/main.ts"], outfile: join(dist, "main.js"), bundle: true,
        platform: "node", format: "cjs", loader: { ".png": "binary" }, external: ["electron", "esbuild", "@babel/core", "@babel/preset-typescript", "babel-preset-solid"] }),
      build({ absWorkingDir: desktop, entryPoints: ["src/preload.ts"], outfile: join(dist, "preload.js"), bundle: true,
        platform: "node", format: "cjs", external: ["electron"] }),
    ]);
    const mainPath = join(dist, "main.js");
    let main = await readFile(mainPath, "utf8");
    main = main.replace(/\b(MCP(?:_BETA)?_PORT = )327[45]\b/g, `$1${mcpPort}`);
    assert(!/\bMCP(?:_BETA)?_PORT = 327[45]\b/.test(main));
    main = replaceOnce(main, /\b\w+\.app\.setAsDefaultProtocolClient\(AUTH_PROTOCOL, process\.execPath, \[[\s\S]*?\]\);/, "void 0;");
    main = replaceOnce(main, /\b\w+\.app\.setAsDefaultProtocolClient\(AUTH_PROTOCOL\);/, "void 0;");
    main = main.replace(/\b[\w.]+\.focus\((?:\{ steal: true \})?\);/g, "void 0;");
    main = replaceOnce(main, /\(\{ setCornerRadius: setNativeCornerRadius, setBackdrop: setNativeBackdrop \} = require\([\s\S]*?"corner_radius\.node"[\s\S]*?\)\);/, "void 0;");
    main = replaceOnce(main, /if \(!\w+\.app\.isPackaged\) \{\s*window\d*\.loadURL\([\s\S]*?\n {2}\} else \{\s*(window\d*\.loadFile\([^\n]+\);)\s*\}/, "$1");
    main = replaceOnce(main, /const appUrl = \w+\.app\.isPackaged \? (.+) : new URL\(DEV_URL\)\.href;/, "const appUrl = $1;");
    main = replaceOnce(main, /const (window\d*) = new \w+\.BrowserWindow\(options\d*\);/, "$&\n  $1.setOpacity(0); $1.showInactive();");
    main = main.replace(/\b(window\d*|target\d*\.window)\.show\(\);/g, "$1.showInactive();");
    main = main.replace(/^ {4}(?:refreshCliShim|healMcpRegistrations|startAnalytics|tray\.start)\([^\n]*\);$/gm, "");
    main = replaceOnce(main, / {4}dapi\.start\(\);/, `$&
    require("electron").ipcMain.handle("render-probe:call", async (event, tool, args, project) => {
      // Each opened project gets its own window, so current() is no longer the probe's.
      if (!require("electron").BrowserWindow.fromWebContents(event.sender)) throw new Error("Unexpected probe renderer");
      return dapi.renderer.call(tool, args, AbortSignal.timeout(20 * 60 * 1000), project);
    });`);
    main = replaceOnce(main, /\bdapi = new DapiServer\d*\(\{/, `$&\n  socketRoot: ${JSON.stringify(tmp)},`);
    await writeFile(mainPath, patchMain ? await patchMain(main, { dir, profile }) : main);
    const preloadPath = join(dist, "preload.js");
    await writeFile(preloadPath, `${await readFile(preloadPath, "utf8")}
require("electron").contextBridge.exposeInMainWorld("renderProbe", (tool, args, project) => require("electron").ipcRenderer.invoke("render-probe:call", tool, args, project));\n`);

    await startApp();

    return {
      dir, profile, close,
      async restart() {
        await stopApp();
        try { await startApp(); }
        catch (error) { throw new Error(`${error.message}\n${logs}`, { cause: error }); }
      },
      evaluate: (expression) => cdp.evaluate(expression),
      async evaluatePage(match, expression) {
        const page = (await pages()).find(({ url }) => match(new URL(url)));
        if (!page) throw new Error("No isolated editor page matches the project");
        const connection = await connect(page);
        try { return await connection.evaluate(expression); }
        finally { connection.close(); }
      },
      async call(tool, args, project = null) {
        const json = await cdp.evaluate(`window.renderProbe(${JSON.stringify(tool)}, ${JSON.stringify(args)}, ${JSON.stringify(project)}).then((data) => JSON.stringify(data, (_key, value) => ArrayBuffer.isView(value) ? { probePng: Array.from(value) } : value))`);
        return JSON.parse(json, (_key, value) => value?.probePng ? Uint8Array.from(value.probePng) : value);
      },
    };
  } catch (error) {
    await close();
    throw new Error(`${error.message}\n${logs}`, { cause: error });
  }
}

const fixture = `import { createEffect, onCleanup, onMount } from "solid-js";
import { useResolution, useTicker } from "@diffusionstudio/jsx";
import * as THREE from ${JSON.stringify(join(root, "node_modules/three/build/three.module.js"))};
function Cube() {
  const { frame } = useTicker();
  let ref;
  onMount(() => {
    const renderer = new THREE.WebGLRenderer({ canvas: ref.element, preserveDrawingBuffer: true, alpha: true });
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 20);
    camera.position.z = 5;
    const sides = [0xaaaaaa, 0xaaaaaa, 0xaaaaaa, 0xaaaaaa, 0xff0000, 0x00ff00].map((color) => new THREE.MeshBasicMaterial({ color }));
    const cube = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), sides);
    cube.name = "cube";
    scene.add(cube);
    ref.inspection3D = { scene, camera };
    createEffect(() => {
      cube.rotation.y = frame() >= 1 ? Math.PI : 0;
      renderer.render(scene, camera);
    });
    onCleanup(() => {
      sides.forEach((material) => material.dispose());
      cube.geometry.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    });
  });
  return <surface id="cube-surface" x={40} y={30} width={80} height={80} ref={ref} />;
}
export default function Project() {
  let overlay;
  const density = useResolution();
  const { frame } = useTicker();
  createEffect(() => {
    const k = density();
    const canvas = overlay.element;
    canvas.width = Math.round(80 * k);
    canvas.height = Math.round(32 * k);
    const ctx = canvas.getContext("2d");
    ctx.scale(k, k);
    ctx.fillStyle = "#8844ff";
    ctx.fillRect(0, 0, 80, 32);
    ctx.fillStyle = "#ffff00";
    // Fixed in scene units: the export draws at another resolution and must compare equal.
    ctx.fillRect(frame() % 24, 2, 12, 20);
  });
  return <stage><scene id="probe" active width={320} height={180} duration="5s" fill="#102030" workarea={["1s", "5s"]}>
    <group id="parent" x={0} y={0} opacity={1} end="3s">
      <rect id="red" x={32} y={20} width={80} height={40} fill="#ff0000" />
    </group>
    <rect id="cropped" x={300} y={95} width={40} height={28} fill="#22aa55" />
    <surface id="overlay" x={192} y={128} width={80} height={32} ref={overlay} />
  </scene><scene id="cube-scene" width={160} height={140} duration="1s" fill="#102030"><Cube /></scene></stage>;
}`;

async function writeFixture(dir) {
  await mkdir(dir);
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "render-probe", main: "index.tsx" }));
  await writeFile(join(dir, "index.tsx"), fixture);
}

function pixels(png, width, height) {
  return execFileSync("ffmpeg", ["-v", "error", "-f", "png_pipe", "-i", "pipe:0", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], { input: png, maxBuffer: width * height * 4 + 4096 });
}

function colourBox(png, width, height, match) {
  const rgba = pixels(png, width, height);
  assert.equal(rgba.length, width * height * 4);
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (!match(rgba[i], rgba[i + 1], rgba[i + 2])) continue;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  assert(right >= left && bottom >= top, "Expected coloured pixels");
  return { x: (left + right + 1) / (2 * width), y: (top + bottom + 1) / (2 * height), width: (right - left + 1) / width, height: (bottom - top + 1) / height };
}

async function run(output) {
  const probe = await launchRenderProbe();
  try {
    const project = join(probe.dir, "project");
    await writeFixture(project);
    const opened = await probe.call("open", { dir: project });
    const deadline = Date.now() + 15_000;
    let structure;
    while (Date.now() < deadline) {
      structure = await probe.call("outline", {}, opened.dir).catch((error) => ({ error: error.message }));
      if (JSON.stringify(structure).includes("index.tsx:probe")) break;
      await delay(100);
    }
    assert(JSON.stringify(structure)?.includes("index.tsx:probe"), `Fixture failed to mount: ${JSON.stringify(structure)}\n${await probe.evaluate("document.body.innerText")}`);
    const frame = 25;
    const subject = (node) => ({ id: node, node, description: node });
    const request = { scene: "probe", frames: [frame], track: null, subjects: [subject("red"), subject("cropped"), subject("overlay")], height: 90, passes: ["bounds"] };
    const capture = await probe.call("capture", { id: "probe", times: [frame / 30], separate: true, resolution: 90 }, opened.dir);
    const single = await probe.call("production_frames", request, project);
    assert.deepEqual(single.images[0].png, capture[0].png);
    assert.equal(single.images[1].pass, "bounds");
    assert.notDeepEqual(single.images[0].png, single.images[1].png);

    const tracking = { ...request, track: { from: 0, to: 119 } };
    const tracked = await probe.call("production_frames", tracking, project);
    const large = await probe.call("production_frames", { ...tracking, height: 180 }, project);
    assert.deepEqual(tracked.images[0].png, capture[0].png);
    assert.equal(tracked.durationInFrames, 120);
    assert.equal(tracked.tracks[0].points.length, 119);
    assert.equal(tracked.tracks[0].points.at(-1).visible, false);
    const sample = tracked.tracks[0].points[frame];
    const scanned = colourBox(tracked.images[0].png, tracked.width, tracked.height, (r, g, b) => r === 255 && g === 0 && b === 0);
    for (const key of Object.keys(scanned)) {
      assert(Math.abs(sample[key] - scanned[key]) < 1 / tracked.height, `Measured ${key}: ${sample[key]}; pixels: ${scanned[key]}`);
      assert(Math.abs(sample[key] - large.tracks[0].points[frame][key]) < 1e-9, `${key} changed with output height`);
    }
    assert(tracked.tracks[1].points[frame].x + tracked.tracks[1].points[frame].width / 2 > 1);
    assert(tracked.uniformity[0].share > 0.5 && tracked.uniformity[0].share < 1);

    // Every frame's hash has to survive a restart, or no approval can carry over.
    const hashed = async (scene, subjects, to, height) => (await probe.call("production_frames", { scene, frames: [], track: { from: 0, to }, subjects, height }, project)).frameHashes;
    const hashes = async () => ({ flat: await hashed("probe", [], 120, 720), solid: await hashed("cube-scene", [], 30, 720) });
    const before = await hashes();
    assert.equal(before.flat.length, 120);
    assert.equal(before.solid.length, 30);
    assert(new Set(before.flat.map(({ hash }) => hash)).size > 1, "A moving scene hashed to one picture");

    // The workarea starts at 1 s: frame 0 is its first frame in the export and in the comparison.
    const exported = join(probe.dir, "probe.mp4");
    await probe.call("export", { id: "probe", path: exported, preset: "final", noAudio: true }, opened.dir);
    const shot = { shot: "one", scene: "probe", start: 0, end: 120, offset: 0 };
    const compared = async (shots) => {
      const started = performance.now();
      const result = await probe.call("production_compare", { path: exported, shots, height: 180 }, project);
      return { ...result, elapsedMs: Math.round(performance.now() - started) };
    };
    const comparison = await compared([shot]);
    assert.equal(comparison.videoFrames, 120);
    assert.equal(comparison.frames.length, 120);
    const worst = Math.max(...comparison.frames.map(({ difference }) => difference.area));
    const shifted = await compared([{ ...shot, start: 12, end: 24 }]);
    const moved = Math.max(...shifted.frames.map(({ difference }) => difference.area));
    assert(moved > 2 * worst, `A 12-frame shift was not seen: ${moved} against ${worst}`);
    console.log(`compare of 120 frames: ${comparison.elapsedMs} ms, worst area ${worst.toFixed(4)}, shifted ${moved.toFixed(4)}`);
    for (const extra of [{ frames: [120] }, { track: { from: 0, to: 121 } }]) {
      await assert.rejects(probe.call("production_frames", { ...request, frames: [], ...extra }, project), /outside the 120-frame workarea/);
    }
    await assert.rejects(compared([{ ...shot, end: 121 }]), /outside the 120-frame workarea/);

    await probe.restart();
    await probe.call("open", { dir: project });
    for (const stop = Date.now() + 15_000; ; await delay(100)) {
      const outline = await probe.call("outline", {}, opened.dir).catch(() => null);
      if (JSON.stringify(outline)?.includes("index.tsx:probe")) break;
      assert(Date.now() < stop, "Fixture did not mount after the restart");
    }
    assert.deepEqual(await hashes(), before, "Frame hashes changed across a restart");

    const video = join(probe.dir, "encoded.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "32x24", "-framerate", "12",
      "-i", "pipe:0", "-c:v", "libx264", "-pix_fmt", "yuv420p", video], {
      input: Buffer.concat([[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]].flatMap((rgb) => Array(32 * 24).fill(Buffer.from(rgb)))),
    });
    const decoded = await probe.call("production_video_frames", { path: video, frames: [2, 0, 1, 2], height: 24 }, project);
    assert.equal(decoded.fps, 12);
    assert.deepEqual(decoded.images.map(({ frame: at }) => at), [2, 0, 1, 2]);
    for (const { frame: at, png } of decoded.images) {
      const rgba = pixels(png, decoded.width, decoded.height);
      assert(rgba[at] > 190 && rgba[(at + 1) % 3] < 25 && rgba[(at + 2) % 3] < 25, `Decoded frame ${at}: RGB ${[...rgba.subarray(0, 3)]}`);
    }
    await assert.rejects(probe.call("production_video_frames", { path: video, frames: [4], height: 24 }, project), /past the 4-frame video/);

    const cube = await probe.call("production_frames", {
      scene: "cube-scene", frames: [0, 1], track: { from: 0, to: 2 }, height: 140,
      subjects: [{ id: "cube", node: "cube-surface", object3d: "cube", description: "Cube with red front and green back" }],
    }, project);
    assert(cube.tracks[0].found, cube.tracks[0].reason);
    assert.deepEqual(cube.tracks[0].points.map(({ facing }) => facing), [0, 180]);
    for (const { frame: at, png } of cube.images) {
      const painted = colourBox(png, cube.width, cube.height, at === 0 ? (r, g, b) => r > 220 && g < 12 && b < 12 : (r, g, b) => g > 220 && r < 12 && b < 12);
      const measured = cube.tracks[0].points[at];
      for (const key of Object.keys(painted)) assert(Math.abs(painted[key] - measured[key]) < 1 / cube.height, `Cube frame ${at} ${key}: measured ${measured[key]}, pixels ${painted[key]}`);
    }
    if (output) {
      await mkdir(output, { recursive: true });
      await Promise.all([
        writeFile(join(output, "clean.png"), tracked.images[0].png),
        writeFile(join(output, "bounds.png"), tracked.images[1].png),
        ...cube.images.map(({ frame: at, png }) => writeFile(join(output, `cube-${at}.png`), png)),
        ...decoded.images.slice(0, 3).map(({ frame: at, png }) => writeFile(join(output, `decoded-${at}.png`), png)),
      ]);
    }
    console.log("Production render probe passed: capture PNG parity, 119 tracked frames at two heights, bounds and pixel scan, equal 2D and 3D frame hashes after a restart, a non-zero workarea compared with its export, exact 12 fps video frames and range error, and a red/green 3D cube at 0°/180°.");
  } finally {
    await probe.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await run(process.argv[2]);
}
