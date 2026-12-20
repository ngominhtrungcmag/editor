/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it } from 'vitest';

import {
  ChildOf,
  Composition,
  Computed,
  Fonts,
  FrameRate,
  Name,
  Root,
  Scene,
  Size,
} from '../traits';
import { createRuntimeWorld } from '../world/create-world';
import { store } from '../world/store';
import { createCompositionDefinition, type CompositionDefinition } from './composition';
import {
  applyCompositionToWorld,
  extractCompositionDefinition,
  resolveWorldComposition,
} from './world';

import type { World } from 'koota';

const worlds: World[] = [];
const track = <T extends World>(world: T): T => (worlds.push(world), world);

afterEach(() => {
  for (const world of worlds.splice(0)) world.destroy();
});

function makeScene(world: World, dims: { width: number; height: number; duration: number }) {
  const root = world.get(Root)!;
  const scene = world.spawn(
    Scene,
    Computed,
    ChildOf(root),
    Name({ value: 'MainScene' }),
    Size(dims),
  );
  const computed = store(world, Computed);
  computed.width[scene.id()] = dims.width;
  computed.height[scene.id()] = dims.height;
  computed.duration[scene.id()] = dims.duration;
  computed.end[scene.id()] = dims.duration;
  return scene;
}

describe('world composition contract helpers', () => {
  it('applyCompositionToWorld validates, binds Composition, and syncs FrameRate', () => {
    const world = track(createRuntimeWorld('apply-valid'));
    const def = createCompositionDefinition({
      id: 'MainScene',
      width: 1280,
      height: 720,
      fps: 60,
      durationInFrames: 180,
      inputProps: { title: 'Hello' },
      assets: { version: 1, folders: [], assets: [] },
    });

    const applied = applyCompositionToWorld(world, def);
    expect(applied).toEqual(def);
    expect(world.get(Composition)).toEqual(def);
    expect(world.get(FrameRate)?.value).toBe(60);
  });

  it('applyCompositionToWorld rejects invalid contract without mutating world state', () => {
    const world = track(createRuntimeWorld('apply-invalid'));
    world.set(FrameRate, { value: 24 });

    const invalid = {
      version: 1,
      id: '',
      width: 0,
      height: 720,
      fps: 60,
      durationInFrames: 100,
      inputProps: {},
      assets: { version: 1, folders: [], assets: [] },
    } as unknown as CompositionDefinition;

    expect(() => applyCompositionToWorld(world, invalid)).toThrow(/INVALID_ID/);
    expect(world.get(Composition)).toBeNull();
    expect(world.get(FrameRate)?.value).toBe(24);
  });

  it('extractCompositionDefinition derives contract fields from world and scene', () => {
    const world = track(createRuntimeWorld('extract-valid'));
    world.set(FrameRate, { value: 24 });
    world.set(Fonts, { list: [{ family: 'Inter', source: 'local' } as never] });
    const scene = makeScene(world, { width: 1920, height: 1080, duration: 240 });

    const result = extractCompositionDefinition(world, scene);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toMatchObject({
        version: 1,
        id: 'MainScene',
        width: 1920,
        height: 1080,
        fps: 24,
        durationInFrames: 240,
        fonts: [{ family: 'Inter' }],
      });
    }
  });

  it('extractCompositionDefinition returns validation failure for zero dimensions/duration', () => {
    const world = track(createRuntimeWorld('extract-invalid'));
    const scene = makeScene(world, { width: 0, height: 0, duration: 0 });

    const result = extractCompositionDefinition(world, scene);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.code === 'INVALID_DIMENSIONS')).toBe(true);
      expect(result.errors.some((e) => e.code === 'INVALID_DURATION')).toBe(true);
    }
  });

  it('resolveWorldComposition prefers explicit, then bound world Composition, then extraction', () => {
    const world = track(createRuntimeWorld('resolve-order'));
    const scene = makeScene(world, { width: 1280, height: 720, duration: 90 });

    // 1. Fallback to extraction
    const extracted = resolveWorldComposition(world, scene);
    expect(extracted.id).toBe('MainScene');
    expect(extracted.fps).toBe(30);

    // 2. Bound world Composition takes precedence over scene extraction
    const bound = createCompositionDefinition({
      id: 'BoundComp',
      width: 1080,
      height: 1920,
      fps: 25,
      durationInFrames: 150,
      inputProps: { mode: 'portrait' },
      assets: { version: 1, folders: [], assets: [] },
    });
    world.set(Composition, bound);
    const fromWorld = resolveWorldComposition(world, scene);
    expect(fromWorld).toEqual(bound);
    expect(world.get(FrameRate)?.value).toBe(25);

    // 3. Explicit composition overrides and updates world Composition
    const explicit = createCompositionDefinition({
      id: 'ExplicitComp',
      width: 3840,
      height: 2160,
      fps: 60,
      durationInFrames: 300,
      inputProps: { mode: '4k' },
      assets: { version: 1, folders: [], assets: [] },
    });
    const fromExplicit = resolveWorldComposition(world, scene, explicit);
    expect(fromExplicit).toEqual(explicit);
    expect(world.get(Composition)).toEqual(explicit);
    expect(world.get(FrameRate)?.value).toBe(60);
  });

  it('resolveWorldComposition blocks corrupted world Composition', () => {
    const world = track(createRuntimeWorld('resolve-corrupt'));
    const scene = makeScene(world, { width: 1280, height: 720, duration: 90 });

    world.set(Composition, { version: 2, id: '' } as unknown as CompositionDefinition);
    expect(() => resolveWorldComposition(world, scene)).toThrow(/INVALID_CONTRACT_VERSION/);
  });
});
