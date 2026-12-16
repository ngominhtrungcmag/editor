/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { getActiveEntity, getLibrary, setPlayhead } from "@diffusionstudio/runtime";
import { editorSession } from "@/dapi/session";
import { importFiles } from "@/engine/asset-actions";
import { invokeTauriMain, tauriProjectRequest } from "@/lib/tauri-desktop";
import { tauriProjectBusy } from "@/projects/pending";
import { writeProject } from "@/projects/host";
import { drawHtmlPaint, mountHtmlPaint, prepareHtmlPaint } from "./html-paint";
import { offlineAudioStream } from "./offline-audio";

function toneWav(): File {
  const samples = 8_000;
  const pcmBytes = samples * 2;
  const bytes = new Uint8Array(44 + pcmBytes);
  const header = new DataView(bytes.buffer);
  const text = new TextEncoder();
  bytes.set(text.encode("RIFF"), 0);
  header.setUint32(4, bytes.length - 8, true);
  bytes.set(text.encode("WAVEfmt "), 8);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, samples, true);
  header.setUint32(28, pcmBytes, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  bytes.set(text.encode("data"), 36);
  header.setUint32(40, pcmBytes, true);
  for (let i = 0; i < samples; i++) header.setInt16(44 + i * 2, Math.round(8000 * Math.sin(i * Math.PI / 10)), true);
  return new File([bytes], "smoke.wav", { type: "audio/wav" });
}

async function request(channel: string, data: string | null) {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop bridge is unavailable.");
  const reply = await invokeTauriMain(core, "smoke-fixture", channel, data);
  if (!reply.ok) throw new Error("The smoke request was rejected.");
  return reply.data;
}

const report = (outcome: string) => request("diagnostics:log", `orbital-smoke: ${outcome}`);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function verifyHtmlPaint(setFailure: (failure: string) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  canvas.hidden = true;
  document.body.append(canvas);
  const root = document.createElement("div");
  root.style.background = "#ed20aa";
  mountHtmlPaint(canvas, root);
  const ctx = canvas.getContext("2d")!;
  const ready = async () => {};
  const check = () => {
    ctx.clearRect(0, 0, 8, 8);
    ctx.save();
    ctx.scale(8 / 3840, 8 / 2160);
    drawHtmlPaint(ctx, root, 3840, 2160, true);
    ctx.restore();
    if (ctx.getImageData(4, 4, 1, 1).data.join(",") !== "237,32,170,255") throw new Error();
  };
  try {
    setFailure("verify 4K HTML paint failed (unexpected preview pixels)");
    await prepareHtmlPaint(root, 3840, 2160, ready);
    check();
    setFailure("verify HTML paint recovery failed (unexpected preview pixels)");
    drawHtmlPaint(ctx, root, 8192, 4320, true);
    await prepareHtmlPaint(root, 3840, 2160, ready);
    check();
  } finally {
    canvas.remove();
  }
}

async function verifyImageRetry() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  canvas.hidden = true;
  document.body.append(canvas);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ed20aa";
  ctx.fillRect(0, 0, 8, 8);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => value ? resolve(value) : reject(new Error()));
  });
  const url = URL.createObjectURL(blob);
  const root = document.createElement("div");
  root.style.backgroundImage = `url("${url}")`;
  mountHtmlPaint(canvas, root);
  const fetchImage = window.fetch;
  const toDataURL = HTMLCanvasElement.prototype.toDataURL;
  let fail = true;
  window.fetch = (...args) => args[0] instanceof URL && args[0].href === url
    ? Promise.reject(new TypeError("Synthetic fetch failure")) : fetchImage(...args);
  HTMLCanvasElement.prototype.toDataURL = function (...args) {
    if (fail) throw new DOMException("Synthetic canvas readback rejection", "SecurityError");
    return toDataURL.apply(this, args);
  };
  try {
    const ready = async () => {};
    const first = await prepareHtmlPaint(root, 8, 8, ready).catch((error: unknown) => error);
    if (!(first instanceof Error) || !first.message.includes("allows CORS")) throw new Error();
    fail = false;
    await prepareHtmlPaint(root, 8, 8, ready);
    ctx.clearRect(0, 0, 8, 8);
    drawHtmlPaint(ctx, root, 8, 8, false);
    if (ctx.getImageData(4, 4, 1, 1).data.join(",") !== "237,32,170,255") throw new Error();
  } finally {
    HTMLCanvasElement.prototype.toDataURL = toDataURL;
    window.fetch = fetchImage;
    URL.revokeObjectURL(url);
    canvas.remove();
  }
}

async function verifyOfflineAudio(setFailure: (failure: string) => void) {
  const channels = 2;
  const frames = 8021;
  const rate = 48000;
  const monoLevel = 0.125;
  const stereo = [
    Float32Array.from({ length: frames }, (_, i) => (i % 128) / 256),
    Float32Array.from({ length: frames }, (_, i) => -(i % 127) / 256),
  ];
  const expected = stereo.map((channel) => channel.map((sample) => sample + monoLevel));
  const connectSources = (context: OfflineAudioContext, output: AudioNode) => {
    const stereoBuffer = context.createBuffer(channels, frames, rate);
    stereo.forEach((samples, channel) => stereoBuffer.copyToChannel(samples, channel));
    const monoBuffer = context.createBuffer(1, frames, rate);
    monoBuffer.copyToChannel(new Float32Array(frames).fill(monoLevel), 0);
    for (const buffer of [stereoBuffer, monoBuffer]) {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(output);
      source.start();
    }
  };
  const matches = (actual: Float32Array, wanted: Float32Array) =>
    actual.length === wanted.length && actual.every((sample, i) => Math.abs(sample - wanted[i]) <= 1e-6);

  const context = new OfflineAudioContext(channels, frames, rate);
  let written = 0;
  const stream = offlineAudioStream(context, channels, async (chunk) => {
    if (chunk.numberOfChannels !== channels) throw new Error();
    for (const [channel, wanted] of expected.entries()) {
      const actual = chunk.getChannelData(channel);
      if (!matches(actual, wanted.subarray(written, written + chunk.length))) {
        if (actual.every((sample) => sample === 0)) {
          setFailure("verify offline audio stream failed (silent channel)");
        } else if (matches(actual, stereo[channel].subarray(written, written + chunk.length))) {
          setFailure("verify offline audio stream failed (mono source missing)");
        }
        throw new Error();
      }
    }
    written += chunk.length;
  });
  connectSources(context, context.destination);
  try {
    setFailure("verify offline audio stream failed (unexpected pause boundary)");
    await stream.advance(0.03);
    await stream.advance(0.15);
    await stream.complete();
    setFailure("verify offline audio stream failed (first chunk)");
    await stream.writeThrough(0.03);
    if (written !== 1440) throw new Error();
    setFailure("verify offline audio stream failed (subsequent chunks)");
    await stream.writeThrough(0.15);
    setFailure("verify offline audio stream failed (tail)");
    await stream.writeThrough(Infinity);
    if (written !== frames) throw new Error();
  } finally {
    stream.dispose();
  }
}

// Each project switch creates a new document. The fixture exercises the native
// create and switch commands, then imports only into the fresh synthetic draft.
export async function run() {
  let failure = "wait for smoke runner failed (startup signal unavailable)";
  try {
    await report("fixture started");
    if (!new URLSearchParams(location.search).has("session")) {
      failure = "wait for smoke runner failed (startup signal unavailable)";
      const deadline = performance.now() + 75_000;
      while (await request("diagnostics:smoke-started", null) !== true) {
        if (performance.now() >= deadline) throw new Error();
        await pause(150);
      }
      failure = "open dashboard failed (New project control is not visible)";
      const uiDeadline = performance.now() + 10_000;
      let control: HTMLElement | undefined;
      while (performance.now() < uiDeadline) {
        control = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="card-button"]'))
          .find((card) => card.textContent?.trim() === "New project");
        if (control && !control.closest("[inert]")) {
          control.scrollIntoView({ block: "nearest" });
          const bounds = control.getBoundingClientRect();
          if (control.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))) break;
        }
        control = undefined;
        await pause(100);
      }
      if (!control) throw new Error();
      await report("dashboard New project control visible");
      control.click();
      return;
    }
    failure = "read draft failed (native request rejected)";
    const project = await tauriProjectRequest("projects:current", undefined);
    if (!project) return;
    if (project.draft) await report("draft document active");
    failure = "wait for active editor failed (synthetic scene did not mount)";
    const deadline = performance.now() + 15_000;
    let session = editorSession();
    while ((session?.project.dir() !== project.dir || tauriProjectBusy()) && performance.now() < deadline) {
      await pause(50);
      session = editorSession();
    }
    if (session?.project.dir() !== project.dir || tauriProjectBusy()) throw new Error();
    if (!project.draft) {
      const scene = getActiveEntity(session.world);
      if (scene) setPlayhead(session.world, scene, 3);
      return;
    }
    const library = getLibrary(session.world);
    failure = "import synthetic audio failed (native import or audio probe rejected)";
    void report("requesting Import Media").catch(() => {});
    const [asset] = await importFiles(library, [toneWav()], "");
    if (asset?.type !== "AUDIO" || asset.path !== "smoke.wav") throw new Error();
    failure = "persist asset manifest failed (asset library write rejected)";
    await library.flush(true);
    await report("synthetic manifest persisted");
    failure = "edit starter JSX failed (source edit rejected or skipped)";
    const { skipped } = await writeProject(project.dir, [
      { kind: "set", source: "index.tsx:stage", props: { background: "#24364a" } },
    ]);
    if (skipped.length) throw new Error();
    await verifyHtmlPaint((step) => { failure = step; });
    failure = "verify HTML paint image retry failed (unexpected pixels or error)";
    await verifyImageRetry();
    failure = "verify offline audio stream failed (unexpected channel samples)";
    await verifyOfflineAudio((step) => { failure = step; });
    await report("fixture ready");
  } catch {
    await report(failure);
  }
}
