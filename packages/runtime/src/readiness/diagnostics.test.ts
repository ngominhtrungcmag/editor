/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it } from 'vitest';

import type { AssetLibrary } from '@orbital/assets';
import type { World } from 'koota';

import { AssetId, FramePromises, Library, Source, SourceError } from '../traits';
import { createRuntimeWorld } from '../world/create-world';
import { holdRender } from './barrier';
import { collectWorldReadinessDiagnostics, isWorldBuffering } from './diagnostics';

const worlds: World[] = [];
const track = <T extends World>(world: T): T => (worlds.push(world), world);

afterEach(() => {
  for (const world of worlds.splice(0)) world.destroy();
});

describe('readiness diagnostics', () => {
  it('reports ready state when no barriers or errors exist', () => {
    const world = track(createRuntimeWorld('diag-ready'));
    expect(isWorldBuffering(world)).toBe(false);
    expect(collectWorldReadinessDiagnostics(world)).toEqual({
      state: 'ready',
      isBuffering: false,
      hasErrors: false,
      pendingBarriers: [],
      failedBarriers: [],
      items: [],
    });
  });

  it('reports buffering state with pending barriers and frame promises', () => {
    const world = track(createRuntimeWorld('diag-buffering'));
    const fontHold = holdRender(world, 'Loading Inter font', 'font');
    const mediaHold = holdRender(world, 'Decoding hero.mp4', 'media');
    world.set(FramePromises, { list: [new Promise<void>(() => {})] });

    expect(isWorldBuffering(world)).toBe(true);
    const diag = collectWorldReadinessDiagnostics(world);
    expect(diag.state).toBe('buffering');
    expect(diag.isBuffering).toBe(true);
    expect(diag.hasErrors).toBe(false);
    expect(diag.pendingBarriers).toHaveLength(2);
    expect(diag.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          barrier: 'Loading Inter font',
          category: 'font',
          status: 'pending',
          remediation: expect.stringContaining('font'),
        }),
        expect.objectContaining({
          barrier: 'Decoding hero.mp4',
          category: 'media',
          status: 'pending',
          remediation: expect.stringContaining('media'),
        }),
        expect.objectContaining({
          barrier: 'frame-promises',
          category: 'media',
          status: 'pending',
        }),
      ]),
    );

    fontHold.release();
    mediaHold.release();
    world.set(FramePromises, { list: [] });
    expect(isWorldBuffering(world)).toBe(false);
    expect(collectWorldReadinessDiagnostics(world).state).toBe('ready');
  });

  it('reports error state for failed barriers, SourceError entities, and missing library assets', () => {
    const world = track(createRuntimeWorld('diag-error'));
    const fakeLibrary = { get: (id: string) => (id === 'present-id' ? ({ id } as never) : undefined) };
    world.set(Library, fakeLibrary as unknown as AssetLibrary);

    const surfaceHold = holdRender(world, 'WebGPU surface', 'surface');
    surfaceHold.fail(new Error('Device lost'));

    world.spawn(
      Source({ value: 'src/index.tsx:12:4' }),
      AssetId({ value: 'broken-asset' }),
      SourceError({ value: '404 Not Found' }),
    );
    world.spawn(
      Source({ value: 'src/index.tsx:20:4' }),
      AssetId({ value: 'missing-asset' }),
    );
    world.spawn(
      Source({ value: 'src/index.tsx:25:4' }),
      AssetId({ value: 'present-id' }),
    );

    const diag = collectWorldReadinessDiagnostics(world);
    expect(diag.state).toBe('error');
    expect(diag.hasErrors).toBe(true);
    expect(diag.failedBarriers).toHaveLength(1);
    expect(diag.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          barrier: 'WebGPU surface',
          category: 'surface',
          status: 'failed',
          remediation: expect.stringContaining('surface'),
        }),
        expect.objectContaining({
          asset: 'broken-asset',
          node: 'src/index.tsx:12:4',
          status: 'failed',
          message: 'Source failed to load: 404 Not Found',
        }),
        expect.objectContaining({
          asset: 'missing-asset',
          node: 'src/index.tsx:20:4',
          status: 'missing',
          remediation: expect.stringContaining('assets.yml'),
        }),
      ]),
    );
    expect(diag.items.some((i) => i.asset === 'present-id')).toBe(false);
  });
});
