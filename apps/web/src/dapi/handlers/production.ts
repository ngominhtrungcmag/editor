/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ALL_FORMATS, BlobSource, CanvasSink, EncodedPacketSink, Input } from "mediabunny";
import { DapiError } from "@orbital/dapi";
import { isAbsoluteSource } from "@orbital/assets";
import { createCapture } from "@/engine/capture";
import { getLibrary, AssetId, Workarea } from "@orbital/runtime";
import { createProjectFS } from "@/projects/fs";
import { requireScene } from "../lib/scene";
import { checkScene } from "./check";
import { inspectFrame, boundsCanvas, uniformity } from "../lib/production-frame";

import type { ProductionCompareRequest, ProductionCompareResult, ProductionFramesRequest, ProductionFramesResult, ProductionVideoFramesRequest, ProductionVideoFramesResult } from "@orbital/dapi";
import type { ToolContext } from "../handler";

const READY_TIMEOUT_MS = 30_000;
const MOUNT_TIMEOUT_MS = 5_000;

/** The scene, once it is on the canvas: a project just opened or edited is briefly without it while it mounts. */
async function mountedScene(id: string, ctx: ToolContext) {
  const deadline = performance.now() + MOUNT_TIMEOUT_MS;
  for (;;) {
    ctx.signal.throwIfAborted();
    const session = ctx.requireSession();
    try {
      return { ...session, scene: requireScene(session.world, id, "production_frames") };
    } catch (error) {
      if (!(error instanceof DapiError && error.code === "not-found") || performance.now() >= deadline) throw error;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
}

export async function productionFrames(args: ProductionFramesRequest, ctx: ToolContext): Promise<ProductionFramesResult> {
  const { world: source, project, scene } = await mountedScene(args.scene, ctx);
  const requested = new Set(args.frames);
  const range = args.track;
  const frames = new Set(requested);
  if (range) for (let frame = range.from; frame < range.to; frame++) frames.add(frame);

  ctx.reportPhase?.("compile");
  const capture = await createCapture(source, scene, { dir: project.dir() });
  try {
    const { createImageEncoder, encodePng, hashPngBytes } = await import("@orbital/encoder");
    const encoder = await createImageEncoder(capture.world, {
      frames: frames.size ? [...frames] : [0], resolution: args.height,
      readinessTimeoutMs: READY_TIMEOUT_MS, signal: ctx.signal, onPhase: ctx.reportPhase,
    });
    try {
      const output = encoder.resize(args.height);
      const images = new Map<number, ProductionFramesResult["images"]>();
      const fullFrameImages: ProductionFramesResult["fullFrameImages"] = [];
      const colours: ProductionFramesResult["uniformity"] = [];
      const camera: ProductionFramesResult["camera"] = [];
      const frameHashes: ProductionFramesResult["frameHashes"] = [];
      const tracks: ProductionFramesResult["tracks"] = args.subjects.map(({ id }) => ({ subject: id, found: false, points: [] }));
      const wantBounds = args.passes?.includes("bounds");
      const ordered = [...frames].sort((a, b) => a - b);
      let currentHeight = args.height;
      let size = output;
      let observation: ReturnType<typeof inspectFrame>;
      let lastYield = performance.now();
      const hashHeight = Math.min(args.height, Math.max(180, Math.round(args.height * 180 / Math.min(encoder.bounds.width, encoder.bounds.height))));
      const tinyHeight = Math.min(args.height, Math.max(32, Math.ceil(2 * encoder.bounds.height / encoder.bounds.width)));
      const workareaStart = capture.node.get(Workarea)?.start ?? 0;

      for (const frame of ordered) {
        const local = frame - workareaStart;
        if (!Number.isSafeInteger(frame) || local < 0 || local >= encoder.durationInFrames) {
          throw new DapiError("invalid-input", `Frame ${frame} is outside the ${encoder.durationInFrames}-frame workarea.`);
        }
      }
      const result = await encoder.renderFrames(async (frame, canvas) => {
        ctx.signal.throwIfAborted();
        recordTracks(frame, observation);
        if (range && frame >= range.from && frame < range.to) {
          const png = await encodePng(canvas);
          frameHashes.push({ frame, hash: hashPngBytes(png) });
        }
        if (requested.has(frame)) {
          fullFrameImages.push(...observation.fullFrameImages);
          camera.push({ frame, matrix: observation.camera });
          colours.push({ frame, share: uniformity(canvas) });
          const pictures: ProductionFramesResult["images"] = [{ frame, png: await encodePng(canvas) }];
          if (wantBounds) pictures.push({ frame, pass: "bounds", png: await encodePng(boundsCanvas(canvas, args.subjects, observation.subjects)) });
          images.set(frame, pictures);
        }
        ctx.reportPhase?.(`frame:${frame}`);
        if (performance.now() - lastYield > 50) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          lastYield = performance.now();
        }
      }, ordered, {
        beforeFrame: (frame) => {
          const height = requested.has(frame) ? args.height : (range ? hashHeight : tinyHeight);
          if (height === currentHeight) return;
          size = encoder.resize(height);
          currentHeight = height;
        },
        beforeDraw: (frame) => {
          // Rendering marks transition partners consumed, changing their schedule for the rest of the draw.
          observation = inspectFrame(capture.world, capture.node, size, encoder.bounds, frame, args.subjects, requested.has(frame));
        },
      });
      if (result.type !== "success") throw result.type === "error" ? result.error : new DapiError("canceled", "Capture canceled.");
      ctx.reportPhase?.("check");
      const { issues } = checkScene(capture.world, capture.node);
      return {
        images: args.frames.flatMap((frame) => images.get(frame)!),
        width: output.width, height: output.height, fps: encoder.composition.fps,
        durationInFrames: encoder.durationInFrames, issues, tracks, fullFrameImages, uniformity: colours, camera, frameHashes, remoteSources: remoteSources(capture.world),
      };

      function recordTracks(frame: number, observation: ReturnType<typeof inspectFrame>): void {
        if (range && (frame < range.from || frame >= range.to)) return;
        observation.subjects.forEach((sample, i) => {
          const track = tracks[i]!;
          if (sample.point) {
            track.found = true;
            track.points.push(sample.point);
            delete track.reason;
          } else if (!track.found) track.reason = sample.reason;
        });
      }
    } finally {
      encoder.dispose();
    }
  } finally {
    capture.dispose();
  }
}

export async function productionVideoFrames(args: ProductionVideoFramesRequest, ctx: ToolContext): Promise<ProductionVideoFramesResult> {
  ctx.signal.throwIfAborted();
  if (!isAbsoluteSource(args.path)) throw new DapiError("invalid-input", "An absolute video file path is required.");
  const file = await createProjectFS("").file(args.path);
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file, { useStreamReader: false }) });
  const abort = () => input.dispose();
  ctx.signal.addEventListener("abort", abort, { once: true });
  try {
    ctx.signal.throwIfAborted();
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new DapiError("wrong-kind", "The file has no video track.");
    const ordered = [...new Set(args.frames)].sort((a, b) => a - b);
    if (ordered.some((frame) => !Number.isSafeInteger(frame) || frame < 0)) throw new DapiError("invalid-input", "Expected non-negative integer frame numbers.");

    // One packet per exported frame. Select by presentation order (even for
    // B-frames / variable timestamps) rather than seeking on an average FPS.
    const timestamps: number[] = [];
    let first = Infinity;
    let end = -Infinity;
    for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true })) {
      ctx.signal.throwIfAborted();
      timestamps.push(packet.timestamp);
      first = Math.min(first, packet.timestamp);
      end = Math.max(end, packet.timestamp + packet.duration);
    }
    timestamps.sort((a, b) => a - b);
    const fps = timestamps.length / (end - first);
    if (!(fps > 0 && Number.isFinite(fps))) throw new DapiError("not-found", "The video has no timed frames.");
    if (ordered.some((frame) => frame >= timestamps.length)) throw new DapiError("not-found", `Requested frame is past the ${timestamps.length}-frame video.`);

    const displayHeight = await track.getDisplayHeight();
    let height = Math.min(displayHeight, args.height);
    let width = Math.max(1, Math.round((await track.getDisplayWidth()) * height / displayHeight));
    const sink = new CanvasSink(track, { width, height, fit: "fill" });
    const { encodePng } = await import("@orbital/encoder");
    const images = new Map<number, Uint8Array>();
    let i = 0;
    for await (const item of sink.canvasesAtTimestamps(ordered.map((frame) => timestamps[frame]!))) {
      ctx.signal.throwIfAborted();
      const frame = ordered[i++]!;
      if (!item || Math.abs(item.timestamp - timestamps[frame]!) > 1e-6) throw new DapiError("not-found", `Could not decode video frame ${frame}.`);
      ({ width, height } = item.canvas);
      images.set(frame, await encodePng(item.canvas));
      ctx.reportPhase?.(`frame:${frame}`);
    }
    if (i !== ordered.length) throw new DapiError("not-found", `Could not decode video frame ${ordered[i]}.`);
    return { images: args.frames.map((frame) => ({ frame, png: images.get(frame)! })), width, height, fps, durationSeconds: await input.computeDuration(), hasAudio: (await input.getAudioTracks()).length > 0 };
  } finally {
    ctx.signal.removeEventListener("abort", abort);
    input.dispose();
  }
}

function remoteSources(world: Parameters<typeof getLibrary>[0]): string[] {
  const used = new Set<string>();
  for (const entity of world.query(AssetId)) {
    const asset = getLibrary(world).get(entity.get(AssetId)?.value ?? "");
    if (asset) used.add(asset.source);
  }
  const sources = [...used].filter((source) => /^https?:\/\//i.test(source));
  return [...new Set(sources)].sort();
}

function compareCanvases(source: HTMLCanvasElement, encoded: HTMLCanvasElement): { mean: number; area: number } {
  const a = source.getContext("2d")!.getImageData(0, 0, source.width, source.height).data;
  const b = encoded.getContext("2d")!.getImageData(0, 0, encoded.width, encoded.height).data;
  let sum = 0;
  const areas = Array.from({ length: 16 * 9 }, () => ({ sum: 0, count: 0 }));
  for (let y = 0; y < source.height; y++) for (let x = 0; x < source.width; x++) {
    const ai = (y * source.width + x) * 4;
    const bx = Math.min(encoded.width - 1, Math.floor((x + 0.5) * encoded.width / source.width));
    const by = Math.min(encoded.height - 1, Math.floor((y + 0.5) * encoded.height / source.height));
    const bi = (by * encoded.width + bx) * 4;
    const difference = (Math.abs(a[ai]! - b[bi]!) + Math.abs(a[ai + 1]! - b[bi + 1]!) + Math.abs(a[ai + 2]! - b[bi + 2]!)) / (3 * 255);
    sum += difference;
    const area = areas[Math.floor(y * 9 / source.height) * 16 + Math.floor(x * 16 / source.width)]!;
    area.sum += difference;
    area.count++;
  }
  return { mean: sum / (source.width * source.height), area: Math.max(...areas.map((item) => item.sum / item.count)) };
}

export async function productionCompare(args: ProductionCompareRequest, ctx: ToolContext): Promise<ProductionCompareResult> {
  if (!isAbsoluteSource(args.path)) throw new DapiError("invalid-input", "An absolute video file path is required.");
  const file = await createProjectFS("").file(args.path);
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file, { useStreamReader: false }) });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new DapiError("wrong-kind", "The file has no video track.");
    const timestamps: number[] = [];
    for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true })) {
      ctx.signal.throwIfAborted();
      timestamps.push(packet.timestamp);
    }
    timestamps.sort((a, b) => a - b);
    const duration = await input.computeDuration();
    void duration;
    const decodedFrames = args.shots.flatMap((shot) => Array.from({ length: Math.max(0, shot.end - shot.start) }, (_, index) => ({ shot, frame: shot.start + index, videoFrame: shot.offset + index })));
    const wanted = decodedFrames.filter((item) => item.videoFrame < timestamps.length);
    const sink = new CanvasSink(track, { height: args.height });
    const decoded = sink.canvasesAtTimestamps(wanted.map((item) => timestamps[item.videoFrame]!))[Symbol.asyncIterator]();
    const results: ProductionCompareResult["frames"] = [];
    for (const shot of args.shots) {
      ctx.signal.throwIfAborted();
      const session = ctx.requireSession();
      const scene = requireScene(session.world, shot.scene, "production_compare");
      const capture = await createCapture(session.world, scene, { dir: session.project.dir() });
      try {
        const { createImageEncoder } = await import("@orbital/encoder");
        const encoder = await createImageEncoder(capture.world, { frames: Array.from({ length: Math.max(0, shot.end - shot.start) }, (_, i) => shot.start + i), resolution: args.height, readinessTimeoutMs: READY_TIMEOUT_MS, signal: ctx.signal, onPhase: ctx.reportPhase });
        try {
          const result = await encoder.renderFrames(async (frame, canvas) => {
            const videoFrame = shot.offset + frame - shot.start;
            if (videoFrame >= timestamps.length) {
              results.push({ shot: shot.shot, frame, videoFrame, difference: null });
              return;
            }
            const next = await decoded.next();
            if (next.done || !next.value) {
              results.push({ shot: shot.shot, frame, videoFrame, difference: null });
            } else {
              results.push({ shot: shot.shot, frame, videoFrame, difference: compareCanvases(canvas, next.value.canvas as HTMLCanvasElement) });
            }
            ctx.reportPhase?.(`compare:${shot.shot}:${frame}`);
          });
          if (result.type !== "success") throw result.type === "error" ? result.error : new DapiError("canceled", "Compare canceled.");
        } finally { encoder.dispose(); }
      } finally { capture.dispose(); }
    }
    return { videoFrames: timestamps.length, frames: results };
  } finally { input.dispose(); }
}
