/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it } from 'vitest';

import type { AssetLibrary } from '@orbital/assets';
import type { World } from 'koota';

import { createCompositionDefinition } from '../contract';
import { holdRender } from '../readiness';
import { ChildOf, Fonts, Library, Playback, Root, Scene } from '../traits';
import { createRuntimeWorld } from '../world/create-world';
import { createCompositionPlayer } from './composition-player';
import {
  renderCompositionFilmstrip,
  renderCompositionThumbnail,
  runCompositionPreflight,
} from './services';

const worlds: World[] = [];
const track = <T extends World>(world: T): T => (worlds.push(world), world);

afterEach(() => {
  for (const world of worlds.splice(0)) world.destroy();
});

function makeWorld(opts?: { withFont?: boolean; withAsset?: boolean }) {
  const world = track(createRuntimeWorld('player-services'));
  const root = world.get(Root)!;
  const scene = world.spawn(Scene, ChildOf(root), Playback);

  if (opts?.withFont) {
    world.set(Fonts, { list: [{ family: 'inter', source: 'local' }] });
  }

  const fakeLibrary = {
    get: (id: string) => (opts?.withAsset && id === 'asset-1' ? ({ id } as never) : undefined),
  };
  world.set(Library, fakeLibrary as unknown as AssetLibrary);

  const composition = createCompositionDefinition({
    id: 'ServiceScene',
    width: 1280,
    height: 720,
    fps: 30,
    durationInFrames: 90,
    inputProps: { title: 'Test' },
    fonts: [
      { family: 'Inter', required: true },
      { family: 'OptionalSerif', required: false },
    ],
    assets: {
      version: 1,
      folders: ['images'],
      assets: [
        {
          id: 'asset-1',
          path: 'images/badge.svg',
          source: 'assets/badge.svg',
          type: 'IMAGE',
          mimeType: 'image/svg+xml',
          width: 128,
          height: 128,
          createdAt: '2026-12-20T00:00:00.000Z',
        },
      ],
    },
  });

  const player = createCompositionPlayer({ world, scene, composition });
  return { world, scene, player, composition };
}

describe('player thumbnail, filmstrip, and preflight services', () => {
  it('renders thumbnails using composition contract and player clock', async () => {
    const { player } = makeWorld({ withFont: true, withAsset: true });

    const thumb = await renderCompositionThumbnail(player, {
      frameIndex: 45,
      renderFrame: (sample, comp) => ({
        frame: sample.frameIndex,
        time: sample.compositionTimeSeconds,
        id: comp.id,
      }),
    });

    expect(thumb).toEqual({
      compositionId: 'ServiceScene',
      frameIndex: 45,
      timeSeconds: 1.5,
      width: 1280,
      height: 720,
      fps: 30,
      data: { frame: 45, time: 1.5, id: 'ServiceScene' },
    });

    const emptyWorld = track(createRuntimeWorld('no-comp'));
    const emptyPlayer = createCompositionPlayer({ world: emptyWorld });
    await expect(
      renderCompositionThumbnail(emptyPlayer, { frameIndex: 0, renderFrame: () => 'x' }),
    ).rejects.toThrow(/Invalid composition definition/);
  });

  it('renders filmstrip in ascending deduplicated order and returns requested order', async () => {
    const { player } = makeWorld({ withFont: true, withAsset: true });
    const renderOrder: number[] = [];

    const strip = await renderCompositionFilmstrip(player, {
      frames: [60, 0, 30, 0],
      renderFrame: (sample) => {
        renderOrder.push(sample.frameIndex);
        return `frame-${sample.frameIndex}`;
      },
    });

    expect(renderOrder).toEqual([0, 30, 60]);
    expect(strip.compositionId).toBe('ServiceScene');
    expect(strip.frames.map((f) => f.data)).toEqual([
      'frame-60',
      'frame-0',
      'frame-30',
      'frame-0',
    ]);
  });

  it('reports missing fonts, missing assets, and pending/failed barriers in preflight', () => {
    const readyCase = makeWorld({ withFont: true, withAsset: true });
    expect(runCompositionPreflight(readyCase.player, readyCase.world)).toMatchObject({
      ok: true,
      readyToExport: true,
      compositionId: 'ServiceScene',
      issues: [],
    });

    const missingCase = makeWorld({ withFont: false, withAsset: false });
    const hold = holdRender(missingCase.world, 'Loading shader', 'surface');
    const pendingReport = runCompositionPreflight(missingCase.player, missingCase.world);
    expect(pendingReport.ok).toBe(false);
    expect(pendingReport.readyToExport).toBe(false);
    expect(pendingReport.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['FONT_UNAVAILABLE', 'ASSET_UNAVAILABLE', 'BARRIER_PENDING']),
    );
    // Optional font (required: false) should not be flagged
    expect(pendingReport.issues.some((i) => i.font === 'OptionalSerif')).toBe(false);

    hold.fail(new Error('Shader compile failed'));
    const failedReport = runCompositionPreflight(missingCase.player, missingCase.world);
    expect(failedReport.issues.some((i) => i.code === 'BARRIER_FAILED')).toBe(true);
  });
});
