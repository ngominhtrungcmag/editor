/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFrameClockSample } from '../clock';
import { MAX_CAMERA_ZOOM, MIN_CAMERA_ZOOM } from '../constants';
import { createCompositionDefinition } from '../contract';
import { holdRender } from '../readiness';
import { Camera, ChildOf, Computed, Playback, Root, Scene } from '../traits';
import { createRuntimeWorld } from '../world/create-world';
import { store } from '../world/store';
import { createCompositionPlayer, type PlayerState } from './composition-player';

import type { World } from 'koota';

const worlds: World[] = [];
const track = <T extends World>(world: T): T => (worlds.push(world), world);

afterEach(() => {
  for (const world of worlds.splice(0)) world.destroy();
});

function makePlayerWorld(fps = 30, durationInFrames = 90) {
  const world = track(createRuntimeWorld('player-test'));
  const root = world.get(Root)!;
  const scene = world.spawn(Scene, ChildOf(root), Playback);
  const composition = createCompositionDefinition({
    id: 'PlayerScene',
    width: 1280,
    height: 720,
    fps,
    durationInFrames,
    inputProps: { title: 'Test' },
    assets: { version: 1, folders: [], assets: [] },
  });
  return { world, scene, composition };
}

describe('CompositionPlayer', () => {
  it('seeks with bounds clamping and matches the canonical export clock', () => {
    const { world, scene, composition } = makePlayerWorld(24, 120);
    const player = createCompositionPlayer({
      world,
      scene,
      composition,
      workareaStartFrame: 10,
    });

    const sample = player.seek(45);
    expect(sample).toEqual(createFrameClockSample(45, 24, 10));
    expect(player.getState().currentFrame).toBe(45);
    expect(store(world, Computed).localTime[scene.id()]).toBe(55);
    expect(store(world, Computed).localTimeInSeconds[scene.id()]).toBeCloseTo(55 / 24, 12);

    // Clamping bounds
    expect(player.seek(-10).frameIndex).toBe(0);
    expect(player.seek(999).frameIndex).toBe(119);
    expect(player.seekTime(1.5).frameIndex).toBe(36);
    expect(player.step(4).frameIndex).toBe(40);
    expect(player.getClockSample()).toEqual(createFrameClockSample(40, 24, 10));
  });

  it('notifies subscribers for play/pause, selection, zoom/viewport, and error updates and cleans up on dispose', () => {
    const { world, scene, composition } = makePlayerWorld(30, 90);
    const player = createCompositionPlayer({ world, scene, composition });

    const observed: PlayerState[] = [];
    const unsubscribe = player.subscribe((state) => observed.push(state));

    player.play();
    expect(player.getState().playbackState).toBe('playing');
    expect(store(world, Playback).playing[scene.id()]).toBe(true);

    player.togglePlay();
    expect(player.getState().playbackState).toBe('paused');
    expect(store(world, Playback).playing[scene.id()]).toBe(false);

    player.selectNode('rect-1');
    expect(player.getState().selectedNodeId).toBe('rect-1');

    player.setZoom(999);
    expect(player.getState().viewport.zoom).toBe(MAX_CAMERA_ZOOM);
    player.setViewport({ zoom: 0.0001, panX: 42, panY: -18 });
    expect(player.getState().viewport).toEqual({
      zoom: MIN_CAMERA_ZOOM,
      panX: 42,
      panY: -18,
    });
    expect(world.get(Root)?.get(Camera)).toMatchObject({
      a: MIN_CAMERA_ZOOM,
      d: MIN_CAMERA_ZOOM,
      e: 42,
      f: -18,
    });

    player.setError({ code: 'RENDER_ERROR', message: 'Decode failed', recoverable: true });
    expect(player.getState().error).toMatchObject({ code: 'RENDER_ERROR', message: 'Decode failed' });

    const countBeforeUnsub = observed.length;
    unsubscribe();
    player.selectNode('rect-2');
    expect(observed).toHaveLength(countBeforeUnsub);

    // Dispose pauses active playback and stops further listener notifications
    const afterDisposeSpy = vi.fn();
    player.subscribe(afterDisposeSpy);
    player.play();
    expect(afterDisposeSpy).toHaveBeenCalledTimes(1);
    player.dispose();
    expect(store(world, Playback).playing[scene.id()]).toBe(false);
    player.selectNode('rect-3');
    expect(afterDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('reflects buffering and failed barriers via refreshReadiness', () => {
    const { world, scene, composition } = makePlayerWorld(30, 90);
    const player = createCompositionPlayer({ world, scene, composition });

    const hold = holdRender(world, 'Loading Inter font', 'font');
    const bufferingDiag = player.refreshReadiness();
    expect(bufferingDiag.state).toBe('buffering');
    expect(player.getState().buffering).toBe(true);
    expect(player.getState().error).toBeNull();

    hold.fail(new Error('Missing font file'));
    const failedDiag = player.refreshReadiness();
    expect(failedDiag.state).toBe('error');
    expect(player.getState().buffering).toBe(false);
    expect(player.getState().error).toMatchObject({
      code: 'FONT_UNAVAILABLE',
      field: 'Loading Inter font',
    });
  });
});
