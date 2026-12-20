/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/// <reference types="node" />

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { COMPOSITION_CONTRACT_VERSION, validateCompositionDefinition } from './composition';

const fixtureDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/orbital-basic',
);

async function readFixtureJson<T = unknown>(relativePath: string): Promise<T> {
  const raw = await readFile(resolve(fixtureDir, relativePath), 'utf8');
  return JSON.parse(raw) as T;
}

describe('orbital-basic fixture & render manifest', () => {
  it('validates render-manifest.sample.json against CompositionDefinition v1', async () => {
    const manifest = await readFixtureJson<{
      version: number;
      composition: unknown;
      props: unknown;
      assets: unknown;
      output: {
        format: string;
        resolution: { width: number; height: number };
        fps: number;
        capturedFrames: number[];
        path: string;
        status: string;
      };
      errors: unknown[];
    }>('render-manifest.sample.json');

    expect(manifest.version).toBe(1);
    expect(manifest.errors).toEqual([]);
    expect(manifest.output).toMatchObject({
      format: 'png',
      resolution: { width: 1280, height: 720 },
      fps: 30,
      capturedFrames: [0, 30, 60],
      status: 'succeeded',
    });

    const validation = validateCompositionDefinition(manifest.composition);
    expect(validation.ok).toBe(true);
    if (validation.ok) {
      expect(validation.value.version).toBe(COMPOSITION_CONTRACT_VERSION);
      expect(validation.value.id).toBe('OrbitalBasic');
      expect(validation.value.width).toBe(1280);
      expect(validation.value.height).toBe(720);
      expect(validation.value.fps).toBe(30);
      expect(validation.value.durationInFrames).toBe(90);
    }
  });

  it('keeps props.json aligned with render-manifest.sample.json', async () => {
    const props = await readFixtureJson<Record<string, unknown>>('props.json');
    const manifest = await readFixtureJson<{
      props: Record<string, unknown>;
      composition: { inputProps: Record<string, unknown> };
    }>('render-manifest.sample.json');

    expect(manifest.props).toEqual(props);
    expect(manifest.composition.inputProps).toEqual(props);
  });

  it('keeps assets.yml and local SVG asset consistent with manifest assets', async () => {
    const [assetsYml, svg, manifest] = await Promise.all([
      readFile(resolve(fixtureDir, 'assets.yml'), 'utf8'),
      readFile(resolve(fixtureDir, 'assets/badge.svg'), 'utf8'),
      readFixtureJson<{
        assets: { version: number; folders: string[]; assets: Array<{ path: string; source: string }> };
        composition: { assets: unknown };
      }>('render-manifest.sample.json'),
    ]);

    expect(assetsYml).toContain('version: 1');
    expect(assetsYml).toContain('path: images/badge.svg');
    expect(assetsYml).toContain('source: assets/badge.svg');
    expect(manifest.composition.assets).toEqual(manifest.assets);
    expect(manifest.assets.assets[0]).toMatchObject({
      path: 'images/badge.svg',
      source: 'assets/badge.svg',
    });

    expect(svg).toContain('<svg');
    expect(svg).toContain('width="128"');
    expect(svg).toContain('height="128"');
    expect(svg.replace('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:\/\//i);
  });

  it('uses deterministic frame-driven animation in index.tsx without wall-clock APIs', async () => {
    const source = await readFile(resolve(fixtureDir, 'index.tsx'), 'utf8');

    expect(source).toContain('useTicker');
    expect(source).toContain('@orbital/jsx');
    expect(source).toContain('images/badge.svg');
    expect(source).toContain('<scene name="OrbitalBasic" width={1280} height={720}');
    expect(source).not.toMatch(/\bDate\.now\b|\bMath\.random\b|\bsetTimeout\b|\bsetInterval\b/);
  });
});
