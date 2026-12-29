/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ALL_FORMATS, BlobSource, CanvasSink, Input } from "mediabunny";
import { Computed, FrameRate, Hidden, ItemIndex, Source, Workarea, entityQuad, getParentNode, getCameraMatrix } from "@orbital/runtime";
import { createCapture } from "@/engine/capture";
import { requireScene } from "../lib/scene";
import { resolveAsset } from "../lib/assets";

import type { Entity, World } from "koota";
import type { ProductionFramesRequest, ProductionFramesResult, ProductionVideoFramesRequest, ProductionVideoFramesResult, Subject, TrackPoint } from "@orbital/dapi";
import type { ToolContext } from "../handler";

const READY_TIMEOUT_MS = 30_000;

function nodeFor(world: World, id: string): Entity | undefined {
  return world.query(Source).find((entity) => entity.get(Source)?.value === id);
}

function opacity(_world: World, entity: Entity): number {
  let value = 1;
  for (let current: Entity | null = entity; current; current = getParentNode(current)) {
    value *= current.get(Computed)?.opacity ?? 1;
    if (current.has(Hidden)) return 0;
  }
  return value;
}

function order(_world: World, entity: Entity): number {
  const path: number[] = [];
  for (let current: Entity | null = entity; current; current = getParentNode(current)) path.push(current.get(ItemIndex)?.value ?? 0);
  return path.reverse().reduce((value, part) => value * 100_000 + part, 0);
}

function point(world: World, entity: Entity, frame: number, width: number, height: number): TrackPoint {
  const quad = entityQuad(world, entity);
  const xs = quad.map(({ x }) => x);
  const ys = quad.map(({ y }) => y);
  const x = Math.min(...xs) / width;
  const y = Math.min(...ys) / height;
  const w = (Math.max(...xs) - Math.min(...xs)) / width;
  const h = (Math.max(...ys) - Math.min(...ys)) / height;
  const alpha = opacity(world, entity);
  const partlyInside = x < 1 && y < 1 && x + w > 0 && y + h > 0;
  return { frame, visible: alpha > 0 && partlyInside, x, y, width: w, height: h, opacity: alpha, order: order(world, entity) };
}

function diagnostic(canvas: HTMLCanvasElement, tracks: Map<string, TrackPoint>, subjects: Subject[], pass: string): void {
  if (pass !== "bounds") return;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.save();
  context.lineWidth = Math.max(2, canvas.width / 640);
  for (const subject of subjects) {
    const item = tracks.get(subject.id);
    if (!item) continue;
    context.strokeStyle = "#ff3355";
    context.strokeRect(item.x * canvas.width, item.y * canvas.height, item.width * canvas.width, item.height * canvas.height);
  }
  context.restore();
}

export async function productionFrames(args: ProductionFramesRequest, ctx: ToolContext): Promise<ProductionFramesResult> {
  const { world: source, project } = ctx.requireSession();
  const scene = requireScene(source, args.scene, "production_frames");
  const capture = await createCapture(source, scene, { dir: project.dir() });
  const requested = [...new Set(args.frames)];
  const tracked = args.track ? Array.from({ length: Math.max(0, args.track.to - args.track.from) }, (_, i) => args.track!.from + i) : [];
  const allFrames = [...new Set([...requested, ...tracked])].sort((a, b) => a - b);
  const images = new Map<number, Uint8Array>();
  const points = new Map<string, TrackPoint[]>();
  const issues: ProductionFramesResult["issues"] = [];
  const fullFrameImages: ProductionFramesResult["fullFrameImages"] = [];
  try {
    if (ctx.signal.aborted) throw new Error("Capture canceled");
    const { createImageEncoder, encodePng } = await import("@orbital/encoder");
    const encoder = await createImageEncoder(capture.world, { frames: allFrames.length ? allFrames : requested, resolution: args.height, readinessTimeoutMs: READY_TIMEOUT_MS, signal: ctx.signal, onPhase: ctx.reportPhase });
    try {
      const width = encoder.bounds.width;
      const height = encoder.bounds.height;
      const result = await encoder.renderFrames(async (frame, canvas, _timecode) => {
        if (ctx.signal.aborted) throw new Error("Capture canceled");
        const frameTracks = new Map<string, TrackPoint>();
        for (const subject of args.subjects) {
          const entity = nodeFor(capture.world, subject.node);
          if (!entity) {
            const prior = points.get(subject.id) ?? [];
            prior.push({ frame, visible: false, x: 0, y: 0, width: 0, height: 0, opacity: 0, order: 0 });
            points.set(subject.id, prior);
            continue;
          }
          const measured = point(capture.world, entity, frame, width, height);
          frameTracks.set(subject.id, measured);
          const prior = points.get(subject.id) ?? [];
          prior.push(measured);
          points.set(subject.id, prior);
        }
        if (requested.includes(frame)) {
          const pass = args.passes?.find((candidate) => candidate === "bounds");
          if (pass) diagnostic(canvas, frameTracks, args.subjects, pass);
          images.set(frame, await encodePng(canvas));
        }
        ctx.reportPhase?.(`frame:${frame}`);
      });
      if (result.type !== "success") throw result.type === "error" ? result.error : new Error("Capture canceled");
      return {
        images: requested.map((frame) => ({ frame, png: images.get(frame)! })),
        width: encoder.bounds.width,
        height: encoder.bounds.height,
        fps: capture.world.get(FrameRate)?.value ?? 30,
        durationInFrames: capture.composition?.durationInFrames ?? capture.node.get(Workarea)?.end ?? 0,
        issues,
        tracks: args.subjects.map((subject) => ({ subject: subject.id, found: nodeFor(capture.world, subject.node) !== undefined, points: points.get(subject.id) ?? [], ...(nodeFor(capture.world, subject.node) ? {} : { reason: `No node named ${subject.node} was found in the captured scene.` }) })),
        fullFrameImages,
        uniformity: requested.map((frame) => ({ frame, share: 0 })),
        camera: requested.map((frame) => ({ frame, matrix: [...getCameraMatrix(capture.world)] })),
      };
    } finally {
      encoder.dispose();
    }
  } finally {
    capture.dispose();
  }
}

export async function productionVideoFrames(args: ProductionVideoFramesRequest, ctx: ToolContext): Promise<ProductionVideoFramesResult> {
  const asset = await resolveAsset(ctx, args.path);
  const blob = await (await import("@orbital/runtime")).getAssetFile(asset);
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob, { useStreamReader: false }) });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("The file has no video track.");
    const first = (await track.getFirstTimestamp()) ?? 0;
    const fps = 30;
    const width = await track.getDisplayWidth();
    const height = await track.getDisplayHeight();
    const scale = Math.min(1, args.height / height);
    const sink = new CanvasSink(track, scale < 1 ? { width: Math.max(1, Math.round(width * scale)) } : undefined);
    const wanted = new Set(args.frames);
    const images: { frame: number; png: Uint8Array }[] = [];
    const { encodePng } = await import("@orbital/encoder");
    for await (const item of sink.canvasesAtTimestamps(args.frames.map((frame) => first + frame / fps))) {
      if (ctx.signal.aborted) throw new Error("Capture canceled");
      const index = images.length;
      if (item && wanted.has(args.frames[index]!)) images.push({ frame: args.frames[index]!, png: await encodePng(item.canvas) });
    }
    return { images, width: Math.round(width * scale), height: Math.round(height * scale), fps, durationSeconds: await input.computeDuration(), hasAudio: (await input.getTracks()).some((candidate) => candidate.type === "audio") };
  } finally { input.dispose(); }
}
