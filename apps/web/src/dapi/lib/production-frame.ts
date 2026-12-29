/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  AssetId, Cache, Caption, ClipsContent, Color, Computed, Culled, DEFAULT_FONT_FAMILY, Geometry, GeometryType,
  Hidden, Host, Library, Mask, Paint, PaintType, ScaleMode, Source, TextStyle, entityQuad, getAsset, getCameraMatrix, getGoogleFonts,
  getParentNode, getScaledImageProps, googleFontUrl, store,
} from "@orbital/runtime";
import { isDapiError } from "@orbital/dapi";
import { isNode, resolveNode } from "./nodes";
import { inspectThree, inspectionCameraMatrix } from "./production-three";

import type { Point, Quad } from "@orbital/runtime";
import type { Entity, World } from "koota";
import type { FullFrameImage, Subject, TrackPoint } from "@orbital/dapi";
import type { SurfaceInspection } from "@orbital/jsx";

export type SubjectSample = { point: TrackPoint; reason?: never } | { point?: never; reason: string };

function cross(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function signedArea(polygon: Point[]): number {
  return polygon.reduce((area, a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    return area + a.x * b.y - a.y * b.x;
  }, 0) / 2;
}

function intersect(polygon: Point[], clip: Point[]): Point[] {
  const sign = Math.sign(signedArea(clip));
  if (!sign) return [];
  for (let i = 0; i < clip.length && polygon.length; i++) {
    const a = clip[i]!;
    const b = clip[(i + 1) % clip.length]!;
    const input = polygon;
    polygon = [];
    for (let j = 0; j < input.length; j++) {
      const p = input[j]!;
      const q = input[(j + 1) % input.length]!;
      const from = cross(a, b, p) * sign;
      const to = cross(a, b, q) * sign;
      if (from >= 0) polygon.push(p);
      if ((from < 0) !== (to < 0)) {
        const t = from / (from - to);
        polygon.push({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) });
      }
    }
  }
  return polygon;
}

function box(left: number, top: number, right: number, bottom: number): Quad {
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
}

type Box = Pick<TrackPoint, "x" | "y" | "width" | "height">;

export function normalizedBox(points: Point[], width: number, height: number): Box {
  if (!points.length) return { x: 0, y: 0, width: 0, height: 0 };
  const xs = points.map(({ x }) => x / width);
  const ys = points.map(({ y }) => y / height);
  const left = Math.min(...xs), right = Math.max(...xs);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top };
}

export function pointOnQuad(quad: Quad, x: number, y: number): Point {
  const [tl, tr, , bl] = quad;
  return { x: tl.x + (tr.x - tl.x) * x + (bl.x - tl.x) * y, y: tl.y + (tr.y - tl.y) * x + (bl.y - tl.y) * y };
}

export function inspectFrame(world: World, scene: Entity, output: { width: number; height: number; scale: number }, composition: { width: number; height: number }, frame: number, subjects: Subject[], inspectImages: boolean) {
  const { width, height, scale } = output;
  const computed = store(world, Computed);
  const cache = store(world, Cache);
  const nodes = new Map<Entity, { quad: Quad; clips: Point[][]; visible: boolean; opacity: number; order: number }>();
  const fullFrameImages: FullFrameImage[] = [];
  const paintRanks: { rank: number; area: number }[] = [];
  const inspections = new Set<SurfaceInspection>();
  let order = 0;
  const scheduled = (node: Entity) => !node.has(Hidden) && computed.visibility[node.id()] !== 0;

  function clipBounds(clip: Entity, matte = false): Point[] | undefined {
    if (clip.has(Hidden)) return undefined;
    const shapes = (cache.children[clip.id()] ?? []).filter((node) => scheduled(node) && (matte || (node.has(Geometry) && node.get(Geometry)?.value !== GeometryType.TEXT)));
    if (shapes.length === 1) return entityQuad(world, shapes[0]!);
    if (!shapes.length) return undefined;
    const points = shapes.flatMap((node) => entityQuad(world, node));
    return box(Math.min(...points.map((p) => p.x)), Math.min(...points.map((p) => p.y)), Math.max(...points.map((p) => p.x)), Math.max(...points.map((p) => p.y)));
  }

  function walk(node: Entity, inherited: Point[][], active: boolean, parentOpacity: number): void {
    const id = node.id();
    const quad = entityQuad(world, node);
    const clips = inherited.slice();
    for (const clip of cache.clipPaths[id] ?? []) {
      const outline = clipBounds(clip);
      if (outline) clips.push(outline);
    }
    for (const mask of cache.masks[id] ?? []) {
      if (mask.get(Mask)?.inverted || mask.has(AssetId)) continue;
      const outline = clipBounds(mask, true);
      if (outline) clips.push(outline);
    }
    const opacity = parentOpacity * (computed.opacity[id] ?? 1);
    active = active && scheduled(node) && !node.has(Culled);
    const clipToAncestors = (polygon: Point[]) => clips.reduce(intersect, polygon);
    const visible = active && opacity > 0 && Math.abs(signedArea(clipToAncestors(quad))) > 0;
    nodes.set(node, { quad, clips, visible, opacity, order: nodes.size });

    if (visible && inspectImages) {
      for (const surface of [node, ...cache.fills[id] ?? []]) {
        if (surface.has(Hidden) || computed.opacity[surface.id()] === 0) continue;
        const registration = surface.get(Host)?.inspection3D;
        if (registration) inspections.add(registration);
      }
    }

    if (visible) {
      const area = inspectImages ? Math.abs(signedArea(clipToAncestors(quad))) / (width * height) : 0;
      // Anything drawn can hide an image below it, not only another full-frame image.
      if (node.has(Color) || node.has(Caption)) paintRanks.push({ rank: order++, area });
      for (const paint of [node, ...cache.fills[id] ?? [], ...cache.strokes[id] ?? []]) {
        if (!paint.has(Paint) || paint.has(Hidden)) continue;
        const alpha = paint === node ? opacity : opacity * (computed.opacity[paint.id()] ?? 1);
        if (alpha <= 0) continue;
        const rank = order++;
        paintRanks.push({ rank, area });
        const type = paint.get(Paint)?.value;
        if (!inspectImages || (type !== PaintType.IMAGE && type !== PaintType.VIDEO)) continue;
        const asset = getAsset(world, paint.get(AssetId)?.value ?? "");
        if (!asset || (asset.type !== "IMAGE" && asset.type !== "VIDEO")) continue;
        const w = computed.width[id]!;
        const h = computed.height[id]!;
        if (!(w > 0 && h > 0)) continue;
        const [x, y, dw, dh] = getScaledImageProps(paint.get(ScaleMode)?.value ?? 0, asset.width, asset.height, w, h);
        const footprint = box(Math.max(0, x) / w, Math.max(0, y) / h, Math.min(w, x + dw) / w, Math.min(h, y + dh) / h)
          .map((p) => pointOnQuad(quad, p.x, p.y));
        if (Math.abs(signedArea(clipToAncestors(footprint))) < width * height * 0.8) continue;
        const name = paint.get(Source)?.value || node.get(Source)?.value;
        if (name) fullFrameImages.push({ frame, node: name, assetPath: asset.source, order: rank, topmost: false, opacity: alpha });
      }
    }

    const childClips = node.has(ClipsContent) ? [...clips, quad] : clips;
    for (const child of cache.children[id] ?? []) walk(child, childClips, active, opacity);
  }

  walk(scene, [box(0, 0, width, height)], true, 1);
  for (const item of fullFrameImages) item.topmost = !paintRanks.some((paint) => paint.rank > item.order && paint.area > 0.05);

  const samples = subjects.map((subject): SubjectSample => {
    let entity: Entity;
    try {
      entity = resolveNode(world, subject.node, subject.object3d ? (node) => isNode(node) || node.get(Paint)?.value === PaintType.SURFACE : undefined);
    } catch (error) {
      if (isDapiError(error)) return { reason: error.message };
      throw error;
    }
    const holder = isNode(entity) ? entity : getParentNode(entity);
    const node = holder === null ? undefined : nodes.get(holder);
    if (!node) return { reason: `Node "${subject.node}" is outside the scene's painted tree.` };
    const { quad, visible, opacity, order } = node;
    if (subject.object3d) {
      const registration = entity.get(Host)?.inspection3D;
      if (!registration) return { reason: `Set the ref's inspection3D = { scene, camera } on surface "${subject.node}" to measure "${subject.object3d}".` };
      const measure = inspectThree(registration, subject.object3d);
      if (measure.reason !== undefined) return { reason: measure.reason };
      const projected = measure.bounds.map((p) => pointOnQuad(quad, p.x, p.y));
      const clipped = [...node.clips, quad].reduce(intersect, projected);
      const alpha = entity === holder ? opacity : (computed.opacity[entity.id()] ?? 1) * opacity;
      return { point: {
        frame, visible: visible && !entity.has(Hidden) && alpha > 0 && measure.visible === true && Math.abs(signedArea(clipped)) > 0,
        opacity: alpha, order, ...normalizedBox(projected, composition.width * scale, composition.height * scale),
        depth: measure.depth, facing: measure.facing, ...(measure.occluded === undefined ? {} : { occluded: measure.occluded }),
      } };
    }
    return { point: { frame, visible, opacity, order, ...normalizedBox(quad, composition.width * scale, composition.height * scale) } };
  });
  const primary = inspections.size === 1 ? inspections.values().next().value : undefined;
  return { subjects: samples, fullFrameImages, inspections, camera: (primary && inspectionCameraMatrix(primary.camera)) || getCameraMatrix(world) };
}

const REMOTE = /^https?:\/\//i;

/**
 * Network sources the captured scene draws or plays. Left out: stylesheet and computed CSS, textures of surfaces without
 * inspection3D or without an image URL, and anything project code fetches itself.
 */
export function remoteSources(world: World): string[] {
  const found = new Set<string>();
  const add = (source: unknown) => { if (typeof source === "string" && REMOTE.test(source)) found.add(source); };

  for (const entity of world.query(AssetId)) add(world.get(Library)?.get(entity.get(AssetId)?.value ?? "")?.source);

  for (const entity of world.query(TextStyle)) {
    // A range only names what it changes; the default family ships with the app.
    const family = entity.get(TextStyle)?.fontFamily;
    const font = family && family !== DEFAULT_FONT_FAMILY ? getGoogleFonts()?.get(family) : undefined;
    if (font) add(googleFontUrl(font));
  }

  for (const entity of world.query(Host)) {
    const host = entity.get(Host);
    const root = host?.element as Partial<ParentNode> | undefined;
    for (const element of root?.querySelectorAll?.("img,video,audio,source,image,[style]") ?? []) {
      const media = element as HTMLMediaElement;
      add(media.currentSrc || media.src || element.getAttribute("href"));
      for (const [, url] of (element.getAttribute("style") ?? "").matchAll(/url\(\s*["']?([^"')]+)/g)) add(url);
    }
    const scene = host?.inspection3D?.scene;
    if (!scene) continue;
    const textures = (holder: object) => {
      for (const value of Object.values(holder)) {
        const texture = value as { isTexture?: boolean; image?: { currentSrc?: string; src?: string } } | null | undefined;
        if (texture?.isTexture) add(texture.image?.currentSrc || texture.image?.src);
      }
    };
    textures(scene);
    scene.traverse((object) => { for (const material of [object.material ?? []].flat()) textures(material); });
  }
  return [...found].sort();
}

export function boundsCanvas(canvas: HTMLCanvasElement, subjects: Subject[], samples: SubjectSample[]): OffscreenCanvas {
  const { width, height } = canvas;
  const output = new OffscreenCanvas(width, height);
  const ctx = output.getContext("2d")!;
  ctx.drawImage(canvas, 0, 0);
  ctx.font = `${Math.max(11, Math.round(height / 40))}px sans-serif`;
  ctx.lineWidth = Math.max(1, height / 300);
  for (const [i, subject] of subjects.entries()) {
    const point = samples[i]?.point;
    if (!point || point.width <= 0 || point.height <= 0) continue;
    const x = (point.x - point.width / 2) * width;
    const y = (point.y - point.height / 2) * height;
    ctx.strokeStyle = point.visible ? "#ff3864" : "#ffc24a";
    ctx.strokeRect(x, y, point.width * width, point.height * height);
    const labelX = Math.max(0, Math.min(x + 3, width - ctx.measureText(subject.id).width - 4));
    const labelY = Math.max(12, Math.min(height - 3, y - 3));
    ctx.strokeStyle = "#000";
    ctx.strokeText(subject.id, labelX, labelY);
    ctx.fillStyle = "#fff";
    ctx.fillText(subject.id, labelX, labelY);
  }
  return output;
}

export function uniformity(canvas: HTMLCanvasElement): number {
  const { width, height } = canvas;
  const data = canvas.getContext("2d")!.getImageData(0, 0, width, height).data;
  const frequencies = new Map<number, number>();
  let highest = 0;
  for (const pixel of new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4)) {
    const count = (frequencies.get(pixel) ?? 0) + 1;
    frequencies.set(pixel, count);
    if (count > highest) highest = count;
  }
  return highest / (width * height);
}
