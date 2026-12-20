/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/// <reference types="node" />

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  assertGoldenCapture,
  canonicalizeJson,
  compareGoldenCapture,
  hashFrameBuffer,
  hashPngBytes,
  sha256Hex,
  type FrameHashRecord,
  type GoldenCaptureFixture,
} from './frame-hash';

const fixtureDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../tests/fixtures/orbital-basic',
);

function fillRectRgba(
  buffer: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number,
  x: number,
  y: number,
  w: number,
  h: number,
  rgba: [number, number, number, number],
) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(canvasWidth, Math.ceil(x + w));
  const y1 = Math.min(canvasHeight, Math.ceil(y + h));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const idx = (py * canvasWidth + px) * 4;
      buffer[idx] = rgba[0];
      buffer[idx + 1] = rgba[1];
      buffer[idx + 2] = rgba[2];
      buffer[idx + 3] = rgba[3];
    }
  }
}

export function rasterizeOrbitalBasicFrame(
  frameIndex: number,
  inputProps: { accent?: string; durationInFrames?: number },
): Uint8ClampedArray {
  const width = 160;
  const height = 90;
  const duration = inputProps.durationInFrames ?? 90;
  const buffer = new Uint8ClampedArray(width * height * 4);

  // Background #10121a
  fillRectRgba(buffer, width, height, 0, 0, width, height, [0x10, 0x12, 0x1a, 255]);

  const accentHex = (inputProps.accent ?? '#6E56CF').replace('#', '');
  const r = Number.parseInt(accentHex.slice(0, 2), 16);
  const g = Number.parseInt(accentHex.slice(2, 4), 16);
  const b = Number.parseInt(accentHex.slice(4, 6), 16);

  const progress = Math.min(1, Math.max(0, frameIndex / (duration - 1)));
  const boxX = Math.round(10 + progress * 80);
  const barWidth = Math.round(15 + progress * 115);

  fillRectRgba(buffer, width, height, boxX, 32, 20, 20, [r, g, b, 255]);
  fillRectRgba(buffer, width, height, 10, 75, barWidth, 2, [r, g, b, 255]);
  return buffer;
}

describe('frame-hash and golden capture', () => {
  it('matches the FIPS 180-4 SHA-256 test vector for "abc"', () => {
    const digest = sha256Hex(new TextEncoder().encode('abc'));
    expect(digest).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(hashPngBytes(new TextEncoder().encode('abc'))).toBe(digest);
  });

  it('produces identical hashes regardless of inputProps key order', () => {
    const pixels = rasterizeOrbitalBasicFrame(0, { accent: '#6E56CF', durationInFrames: 90 });

    const recordA = hashFrameBuffer(pixels, {
      frameIndex: 0,
      width: 160,
      height: 90,
      compositionId: 'OrbitalBasic',
      inputProps: { a: 1, b: { x: 2, y: 3 } },
    });
    const recordB = hashFrameBuffer(pixels, {
      frameIndex: 0,
      width: 160,
      height: 90,
      compositionId: 'OrbitalBasic',
      inputProps: { b: { y: 3, x: 2 }, a: 1 },
    });

    expect(canonicalizeJson({ a: 1, b: { x: 2, y: 3 } })).toBe('{"a":1,"b":{"x":2,"y":3}}');
    expect(canonicalizeJson({ b: { y: 3, x: 2 }, a: 1 })).toBe('{"a":1,"b":{"x":2,"y":3}}');
    expect(recordA).toEqual(recordB);
  });

  it('changes frameHash on single-pixel, frame-index, or inputProps differences', () => {
    const basePixels = rasterizeOrbitalBasicFrame(0, { accent: '#6E56CF', durationInFrames: 90 });
    const base = hashFrameBuffer(basePixels, {
      frameIndex: 0,
      width: 160,
      height: 90,
      compositionId: 'OrbitalBasic',
      inputProps: { accent: '#6E56CF' },
    });

    const singlePixelPixels = new Uint8ClampedArray(basePixels);
    singlePixelPixels[0] = (singlePixelPixels[0]! + 1) % 256;
    const pixelChanged = hashFrameBuffer(singlePixelPixels, {
      frameIndex: 0,
      width: 160,
      height: 90,
      compositionId: 'OrbitalBasic',
      inputProps: { accent: '#6E56CF' },
    });
    expect(pixelChanged.pixelHash).not.toBe(base.pixelHash);
    expect(pixelChanged.frameHash).not.toBe(base.frameHash);

    const frameChanged = hashFrameBuffer(basePixels, {
      frameIndex: 1,
      width: 160,
      height: 90,
      compositionId: 'OrbitalBasic',
      inputProps: { accent: '#6E56CF' },
    });
    expect(frameChanged.inputHash).not.toBe(base.inputHash);
    expect(frameChanged.frameHash).not.toBe(base.frameHash);

    const propChanged = hashFrameBuffer(basePixels, {
      frameIndex: 0,
      width: 160,
      height: 90,
      compositionId: 'OrbitalBasic',
      inputProps: { accent: '#38BDF8' },
    });
    expect(propChanged.inputHash).not.toBe(base.inputHash);
    expect(propChanged.frameHash).not.toBe(base.frameHash);
  });

  it('passes golden capture comparison against tests/fixtures/orbital-basic/golden-frames.json', async () => {
    const [propsRaw, goldenRaw] = await Promise.all([
      readFile(resolve(fixtureDir, 'props.json'), 'utf8'),
      readFile(resolve(fixtureDir, 'golden-frames.json'), 'utf8'),
    ]);
    const inputProps = JSON.parse(propsRaw) as { accent: string; durationInFrames: number };
    const golden = JSON.parse(goldenRaw) as GoldenCaptureFixture;

    const actualFrames: FrameHashRecord[] = [0, 45].map((frameIndex) =>
      hashFrameBuffer(rasterizeOrbitalBasicFrame(frameIndex, inputProps), {
        frameIndex,
        width: 160,
        height: 90,
        compositionId: golden.compositionId,
        inputProps,
      }),
    );

    const comparison = compareGoldenCapture(golden, actualFrames);
    expect(comparison).toEqual({
      ok: true,
      checkedFrames: 2,
      mismatches: [],
    });
    expect(() => assertGoldenCapture(golden, actualFrames)).not.toThrow();
  });

  it('reports frame index, expected hash, and actual hash on golden mismatch', async () => {
    const [propsRaw, goldenRaw] = await Promise.all([
      readFile(resolve(fixtureDir, 'props.json'), 'utf8'),
      readFile(resolve(fixtureDir, 'golden-frames.json'), 'utf8'),
    ]);
    const inputProps = JSON.parse(propsRaw) as { accent: string; durationInFrames: number };
    const golden = JSON.parse(goldenRaw) as GoldenCaptureFixture;

    const tamperedPixels = rasterizeOrbitalBasicFrame(45, inputProps);
    tamperedPixels[12] = (tamperedPixels[12]! + 5) % 256;

    const actualFrames: FrameHashRecord[] = [
      hashFrameBuffer(rasterizeOrbitalBasicFrame(0, inputProps), {
        frameIndex: 0,
        width: 160,
        height: 90,
        compositionId: golden.compositionId,
        inputProps,
      }),
      hashFrameBuffer(tamperedPixels, {
        frameIndex: 45,
        width: 160,
        height: 90,
        compositionId: golden.compositionId,
        inputProps,
      }),
    ];

    const comparison = compareGoldenCapture(golden, actualFrames);
    expect(comparison.ok).toBe(false);
    expect(comparison.mismatches).toHaveLength(1);
    expect(comparison.mismatches[0]).toMatchObject({
      frameIndex: 45,
      reason: 'hash_mismatch',
    });

    const expectedHash = golden.frames.find((f) => f.frameIndex === 45)!.frameHash;
    const actualHash = actualFrames[1]!.frameHash;
    expect(() => assertGoldenCapture(golden, actualFrames)).toThrow(
      new RegExp(`Frame 45.*${expectedHash}.*${actualHash}`),
    );
  });
});
