/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/// <reference types="node" />

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubGlobal(
    'DOMMatrix',
    class {
      a = 1;
      b = 0;
      c = 0;
      d = 1;
      e = 0;
      f = 0;
      constructor(init?: number[]) {
        if (Array.isArray(init) && init.length >= 6) {
          [this.a, this.b, this.c, this.d, this.e, this.f] = init as [
            number,
            number,
            number,
            number,
            number,
            number,
          ];
        }
      }
    },
  );
});

import { resetCamera } from '../actions/camera';
import { applyFrameClockToWorld } from '../clock';
import { PaintType } from '../constants';
import {
  assetSystem,
  motionSystem,
  playbackSystem,
  renderSystem,
  transformSystem,
} from '../systems';
import {
  Cache,
  ChildOf,
  Color,
  Computed,
  Geometry,
  ItemIndex,
  LocalTransform,
  Mode,
  Name,
  Paint,
  Pivot,
  Playback,
  Position,
  RenderSurface,
  Root,
  Scene,
  Size,
  Tickers,
  Trim,
  WorldBounds,
  WorldTransform,
} from '../traits';
import { createRuntimeWorld } from '../world/create-world';
import { store } from '../world/store';
import { createCompositionDefinition, type CompositionDefinition } from './composition';
import { applyCompositionToWorld } from './world';

import type { World } from 'koota';

export type PixelTolerance = {
  maxChannelDelta: number;
  maxMismatchRatio: number;
};

export type PixelComparisonResult = {
  equivalent: boolean;
  maxChannelDelta: number;
  mismatchedPixels: number;
  totalPixels: number;
  mismatchRatio: number;
};

export function comparePixelBuffers(
  expected: Uint8ClampedArray,
  actual: Uint8ClampedArray,
  tolerance: PixelTolerance,
): PixelComparisonResult {
  if (expected.length !== actual.length || expected.length % 4 !== 0) {
    throw new RangeError('Pixel buffers must have identical RGBA byte lengths');
  }

  const totalPixels = expected.length / 4;
  let maxChannelDelta = 0;
  let mismatchedPixels = 0;

  for (let i = 0; i < expected.length; i += 4) {
    const delta = Math.max(
      Math.abs(expected[i]! - actual[i]!),
      Math.abs(expected[i + 1]! - actual[i + 1]!),
      Math.abs(expected[i + 2]! - actual[i + 2]!),
      Math.abs(expected[i + 3]! - actual[i + 3]!),
    );
    if (delta > maxChannelDelta) maxChannelDelta = delta;
    if (delta > tolerance.maxChannelDelta) mismatchedPixels += 1;
  }

  const mismatchRatio = totalPixels === 0 ? 0 : mismatchedPixels / totalPixels;
  const equivalent = mismatchRatio <= tolerance.maxMismatchRatio;

  return {
    equivalent,
    maxChannelDelta,
    mismatchedPixels,
    totalPixels,
    mismatchRatio,
  };
}

type RectBox = { x: number; y: number; width: number; height: number };

type CanvasState = {
  transform: [number, number, number, number, number, number];
  clip: RectBox;
  fillStyle: string;
  globalAlpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
};

function parseHexColor(color: string): [number, number, number, number] {
  const hex = color.startsWith('#') ? color.slice(1) : color;
  if (hex.length === 6) {
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    return [r, g, b, 255];
  }
  if (hex.length === 8) {
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    const a = Number.parseInt(hex.slice(6, 8), 16);
    return [r, g, b, a];
  }
  return [0, 0, 0, 255];
}

function intersectRect(a: RectBox, b: RectBox): RectBox {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
}

function createSoftwareCanvas(width: number, height: number) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const stack: CanvasState[] = [];
  let state: CanvasState = {
    transform: [1, 0, 0, 1, 0, 0],
    clip: { x: 0, y: 0, width, height },
    fillStyle: '#000000',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
  };
  let pathBox: RectBox | null = null;

  const transformBox = (box: RectBox): RectBox => {
    const [a, b, c, d, e, f] = state.transform;
    const corners = [
      [box.x, box.y],
      [box.x + box.width, box.y],
      [box.x, box.y + box.height],
      [box.x + box.width, box.y + box.height],
    ].map(([x, y]) => [a * x! + c * y! + e, b * x! + d * y! + f] as const);

    const xs = corners.map(([x]) => x);
    const ys = corners.map(([, y]) => y);
    const minX = Math.floor(Math.min(...xs));
    const minY = Math.floor(Math.min(...ys));
    const maxX = Math.ceil(Math.max(...xs));
    const maxY = Math.ceil(Math.max(...ys));
    return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
  };

  const paintBox = (box: RectBox) => {
    const clipped = intersectRect(transformBox(box), state.clip);
    if (clipped.width <= 0 || clipped.height <= 0) return;

    const [sr, sg, sb, sa] = parseHexColor(state.fillStyle);
    const srcAlpha = (sa / 255) * Math.max(0, Math.min(1, state.globalAlpha));
    if (srcAlpha <= 0) return;

    for (let y = clipped.y; y < clipped.y + clipped.height; y++) {
      for (let x = clipped.x; x < clipped.x + clipped.width; x++) {
        const idx = (y * width + x) * 4;
        const dstAlpha = pixels[idx + 3]! / 255;
        const outAlpha = srcAlpha + dstAlpha * (1 - srcAlpha);
        if (outAlpha <= 0) continue;

        pixels[idx] = Math.round((sr * srcAlpha + pixels[idx]! * dstAlpha * (1 - srcAlpha)) / outAlpha);
        pixels[idx + 1] = Math.round(
          (sg * srcAlpha + pixels[idx + 1]! * dstAlpha * (1 - srcAlpha)) / outAlpha,
        );
        pixels[idx + 2] = Math.round(
          (sb * srcAlpha + pixels[idx + 2]! * dstAlpha * (1 - srcAlpha)) / outAlpha,
        );
        pixels[idx + 3] = Math.round(outAlpha * 255);
      }
    }
  };

  const ctx = {
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(value: string) {
      state.fillStyle = value;
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(value: number) {
      state.globalAlpha = value;
    },
    get globalCompositeOperation() {
      return state.globalCompositeOperation;
    },
    set globalCompositeOperation(value: GlobalCompositeOperation) {
      state.globalCompositeOperation = value;
    },
    filter: 'none',
    lineDashOffset: 0,
    setLineDash() {},
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      state.transform = [a, b, c, d, e, f];
    },
    transform(a2: number, b2: number, c2: number, d2: number, e2: number, f2: number) {
      const [a1, b1, c1, d1, e1, f1] = state.transform;
      state.transform = [
        a1 * a2 + c1 * b2,
        b1 * a2 + d1 * b2,
        a1 * c2 + c1 * d2,
        b1 * c2 + d1 * d2,
        a1 * e2 + c1 * f2 + e1,
        b1 * e2 + d1 * f2 + f1,
      ];
    },
    getTransform() {
      const [a, b, c, d, e, f] = state.transform;
      return { a, b, c, d, e, f };
    },
    clearRect(x: number, y: number, w: number, h: number) {
      const clipped = intersectRect(transformBox({ x, y, width: w, height: h }), state.clip);
      for (let py = clipped.y; py < clipped.y + clipped.height; py++) {
        for (let px = clipped.x; px < clipped.x + clipped.width; px++) {
          const idx = (py * width + px) * 4;
          pixels[idx] = 0;
          pixels[idx + 1] = 0;
          pixels[idx + 2] = 0;
          pixels[idx + 3] = 0;
        }
      }
    },
    fillRect(x: number, y: number, w: number, h: number) {
      paintBox({ x, y, width: w, height: h });
    },
    save() {
      stack.push({
        transform: [...state.transform],
        clip: { ...state.clip },
        fillStyle: state.fillStyle,
        globalAlpha: state.globalAlpha,
        globalCompositeOperation: state.globalCompositeOperation,
      });
    },
    restore() {
      const prev = stack.pop();
      if (prev) state = prev;
    },
    beginPath() {
      pathBox = null;
    },
    rect(x: number, y: number, w: number, h: number) {
      pathBox = { x, y, width: w, height: h };
    },
    roundRect(x: number, y: number, w: number, h: number) {
      pathBox = { x, y, width: w, height: h };
    },
    moveTo() {},
    lineTo() {},
    arcTo() {},
    closePath() {},
    clip() {
      if (pathBox) {
        state.clip = intersectRect(state.clip, transformBox(pathBox));
      }
    },
    fill() {
      if (pathBox) paintBox(pathBox);
    },
  };

  return {
    canvas: { width, height } as unknown as HTMLCanvasElement,
    ctx: ctx as unknown as CanvasRenderingContext2D,
    pixels,
  };
}

const fixtureManifestPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/orbital-basic/render-manifest.sample.json',
);

const worlds: World[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const world of worlds.splice(0)) world.destroy();
});

async function renderFixtureFrame(options: {
  frameIndex: number;
  accentColor?: string;
  width?: number;
  height?: number;
}): Promise<{ pixels: Uint8ClampedArray; composition: CompositionDefinition<{ accent: string }> }> {
  const sampleManifest = JSON.parse(await readFile(fixtureManifestPath, 'utf8')) as {
    composition: CompositionDefinition<{ accent?: string }>;
  };

  const width = options.width ?? 160;
  const height = options.height ?? 90;
  const durationInFrames = sampleManifest.composition.durationInFrames;
  const accent = options.accentColor ?? sampleManifest.composition.inputProps?.accent ?? '#6E56CF';
  const accentNumber = Number.parseInt(accent.replace('#', ''), 16);

  const composition = createCompositionDefinition({
    id: sampleManifest.composition.id,
    width,
    height,
    fps: sampleManifest.composition.fps,
    durationInFrames,
    inputProps: { accent },
    assets: sampleManifest.composition.assets,
    fonts: sampleManifest.composition.fonts,
    error: null,
  });

  const world = createRuntimeWorld('deterministic-render');
  worlds.push(world);

  const surface = createSoftwareCanvas(width, height);
  world.set(Mode, { value: 'offline-video' });
  world.set(RenderSurface, { canvas: surface.canvas, ctx: surface.ctx, resolution: 1 });
  resetCamera(world);
  applyCompositionToWorld(world, composition);

  const derived = [Computed, Cache, LocalTransform, WorldTransform, WorldBounds, Pivot] as const;

  const root = world.get(Root)!;
  const scene = world.spawn(
    ...derived,
    Scene,
    ChildOf(root),
    Name({ value: composition.id }),
    Geometry,
    Paint({ value: PaintType.SOLID }),
    Color({ value: 0x10121a }),
    Size({ width, height }),
    Playback,
    Trim({ start: 0, end: durationInFrames }),
  );
  store(world, Playback).playing[scene.id()] = true;

  const box = world.spawn(
    ...derived,
    ChildOf(scene),
    ItemIndex({ value: 0 }),
    Geometry,
    Paint({ value: PaintType.SOLID }),
    Color({ value: accentNumber }),
    Position({ x: 10, y: 32 }),
    Size({ width: 20, height: 20 }),
    Trim({ start: 0, end: durationInFrames }),
  );
  store(world, Cache).children[scene.id()] = [box];

  const computed = store(world, Computed);
  computed.start[scene.id()] = 0;
  computed.end[scene.id()] = durationInFrames;
  computed.duration[scene.id()] = durationInFrames;
  computed.start[box.id()] = 0;
  computed.end[box.id()] = durationInFrames;
  computed.duration[box.id()] = durationInFrames;

  // Frame-driven animation derived strictly from composition localTime.
  world.get(Tickers)?.add(() => {
    const currentFrame = store(world, Computed).localTime[scene.id()] ?? 0;
    const progress = Math.min(1, Math.max(0, currentFrame / (durationInFrames - 1)));
    const boxX = Math.round(10 + progress * 80);
    const barW = Math.round(20 + progress * 100);
    box.set(Position, { x: boxX, y: 32 });
    box.set(Size, { width: barW, height: 20 });
  });

  applyFrameClockToWorld(world, scene.id(), options.frameIndex, 0);
  assetSystem(world);
  playbackSystem(world);
  motionSystem(world);
  transformSystem(world);
  renderSystem(world);

  return { pixels: surface.pixels, composition };
}

describe('deterministic render contract', () => {
  it('produces pixel-identical output for the same composition, frame, and props across repeated runs', async () => {
    let fakeWallClock = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => fakeWallClock);
    vi.spyOn(performance, 'now').mockImplementation(() => fakeWallClock);

    const run1 = await renderFixtureFrame({ frameIndex: 30, accentColor: '#6E56CF' });
    fakeWallClock = 9_999_999;
    const run2 = await renderFixtureFrame({ frameIndex: 30, accentColor: '#6E56CF' });

    const comparison = comparePixelBuffers(run1.pixels, run2.pixels, {
      maxChannelDelta: 0,
      maxMismatchRatio: 0,
    });

    expect(comparison.equivalent).toBe(true);
    expect(comparison.maxChannelDelta).toBe(0);
    expect(comparison.mismatchedPixels).toBe(0);
    expect(run1.pixels.some((channel) => channel !== 0)).toBe(true);
  });

  it('produces distinct pixel output for different frames of the same composition and props', async () => {
    const frame0 = await renderFixtureFrame({ frameIndex: 0, accentColor: '#6E56CF' });
    const frame45 = await renderFixtureFrame({ frameIndex: 45, accentColor: '#6E56CF' });

    const comparison = comparePixelBuffers(frame0.pixels, frame45.pixels, {
      maxChannelDelta: 0,
      maxMismatchRatio: 0,
    });

    expect(comparison.equivalent).toBe(false);
    expect(comparison.mismatchedPixels).toBeGreaterThan(0);
  });

  it('produces distinct pixel output for different inputProps at the same frame', async () => {
    const blue = await renderFixtureFrame({ frameIndex: 30, accentColor: '#38bdf8' });
    const orange = await renderFixtureFrame({ frameIndex: 30, accentColor: '#f97316' });

    const comparison = comparePixelBuffers(blue.pixels, orange.pixels, {
      maxChannelDelta: 0,
      maxMismatchRatio: 0,
    });

    expect(comparison.equivalent).toBe(false);
    expect(comparison.mismatchedPixels).toBeGreaterThan(0);
  });

  it('enforces explicit pixel channel and mismatch ratio tolerances', () => {
    const expected = new Uint8ClampedArray([
      10, 20, 30, 255,
      10, 20, 30, 255,
      10, 20, 30, 255,
      10, 20, 30, 255,
    ]);
    const actual = new Uint8ClampedArray([
      12, 20, 30, 255, // delta = 2
      10, 20, 30, 255, // delta = 0
      10, 20, 30, 255, // delta = 0
      10, 20, 30, 255, // delta = 0
    ]);

    expect(
      comparePixelBuffers(expected, actual, { maxChannelDelta: 2, maxMismatchRatio: 0 }).equivalent,
    ).toBe(true);
    expect(
      comparePixelBuffers(expected, actual, { maxChannelDelta: 1, maxMismatchRatio: 0 }).equivalent,
    ).toBe(false);
    expect(
      comparePixelBuffers(expected, actual, { maxChannelDelta: 1, maxMismatchRatio: 0.25 }).equivalent,
    ).toBe(true);
    expect(
      comparePixelBuffers(expected, actual, { maxChannelDelta: 1, maxMismatchRatio: 0.2 }).equivalent,
    ).toBe(false);
  });
});
