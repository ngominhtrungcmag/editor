/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFrameClockSample } from '../clock';
import { MAX_CAMERA_ZOOM, MIN_CAMERA_ZOOM } from '../constants';
import { createCompositionDefinition } from '../contract';
import { holdRender } from '../readiness';
import { Camera, ChildOf, Composition, Computed, Playback, Root, Scene } from '../traits';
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
  it('supports embeddable input-prop variants without mutating the source definition', () => {
    const { world, scene, composition } = makePlayerWorld(30, 90);
    const original = composition.inputProps;
    const onInputPropsChange = vi.fn();
    const player = createCompositionPlayer({
      world,
      scene,
      composition,
      inputProps: { title: 'Preview variant', accent: '#6E56CF' },
      onInputPropsChange,
    });

    expect(composition.inputProps).toBe(original);
    expect(player.getInputProps()).toEqual({ title: 'Preview variant', accent: '#6E56CF' });
    expect(player.getState().composition?.inputProps).toEqual({
      title: 'Preview variant',
      accent: '#6E56CF',
    });

    const observed: PlayerState[] = [];
    player.subscribe((state) => observed.push(state));
    const updated = player.setInputProps({ title: 'Second variant' });

    expect(updated.inputProps).toEqual({ title: 'Second variant' });
    expect(player.getInputProps()).toEqual({ title: 'Second variant' });
    expect(composition.inputProps).toBe(original);
    expect(observed.at(-1)?.composition?.inputProps).toEqual({ title: 'Second variant' });
    expect(onInputPropsChange).toHaveBeenCalledWith(
      { title: 'Second variant' },
      expect.objectContaining({ inputProps: { title: 'Second variant' } }),
    );
  });

  it('replaces props with null and remounts using the bound composition snapshot', () => {
    const { world, scene, composition } = makePlayerWorld();
    const onInputPropsChange = vi.fn();
    const player = createCompositionPlayer({ world, scene, composition, onInputPropsChange });

    const next = player.setInputProps(null);

    expect(next.inputProps).toBeNull();
    expect(player.getInputProps()).toBeNull();
    expect(composition.inputProps).toEqual({ title: 'Test' });
    expect(onInputPropsChange).toHaveBeenCalledWith(null, expect.objectContaining({ inputProps: null }));
  });

  it('rejects input-prop changes before a composition is available', () => {
    const world = track(createRuntimeWorld('player-no-composition'));
    const player = createCompositionPlayer({ world });

    expect(() => player.setInputProps({ title: 'Missing' })).toThrow(/before a composition is loaded/);
  });

  it('applies input props to an already bound composition when no explicit definition is supplied', () => {
    const { world, scene, composition } = makePlayerWorld();
    world.set(Composition, composition);

    const player = createCompositionPlayer({ world, scene, inputProps: { title: 'Bound variant' } });

    expect(player.getInputProps()).toEqual({ title: 'Bound variant' });
    expect(world.get(Composition)).toMatchObject({ inputProps: { title: 'Bound variant' } });
  });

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

  it('sanitizes non-finite seek, time, viewport, and zoom inputs', () => {
    const { world, scene, composition } = makePlayerWorld(30, 90);
    const player = createCompositionPlayer({
      world,
      scene,
      composition,
      initialViewport: { zoom: Number.NaN, panX: Number.POSITIVE_INFINITY, panY: Number.NEGATIVE_INFINITY },
    });

    const initialViewport = player.getState().viewport;
    expect(initialViewport.zoom).toBe(1);
    expect(Number.isFinite(initialViewport.panX)).toBe(true);
    expect(Number.isFinite(initialViewport.panY)).toBe(true);
    expect(player.seek(Number.NaN).frameIndex).toBe(0);
    expect(player.seekTime(Number.POSITIVE_INFINITY).frameIndex).toBe(0);
    expect(player.setViewport({ panX: Number.NaN, panY: Number.POSITIVE_INFINITY })).toEqual(initialViewport);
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
