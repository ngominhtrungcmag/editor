/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { playbackSystem } from '../systems/playback';
import { ChildOf, Computed, FrameRate, Mode, Playback, Root, Scene, Time } from '../traits';
import { createRuntimeWorld } from '../world/create-world';
import { store } from '../world/store';
import {
  applyFrameClockToWorld,
  assertValidFps,
  createFrameClock,
  createFrameClockSample,
  frameIndexToSeconds,
  secondsToFrameIndex,
} from './frame-clock';

import type { World } from 'koota';

const worlds: World[] = [];
const track = <T extends World>(world: T): T => (worlds.push(world), world);

afterEach(() => {
  vi.restoreAllMocks();
  for (const world of worlds.splice(0)) world.destroy();
});

describe('frame clock', () => {
  it('produces identical samples and world state regardless of prior Time.now', () => {
    const worldA = track(createRuntimeWorld('clock-a'));
    const worldB = track(createRuntimeWorld('clock-b'));
    worldA.set(FrameRate, { value: 30 });
    worldB.set(FrameRate, { value: 30 });

    const sceneA = worldA.spawn(Scene);
    const sceneB = worldB.spawn(Scene);

    // Seed arbitrary drifted wall-clock state on worldB before applying frame clock.
    worldB.set(Time, { now: 987654.321, delta: 999 });

    const sampleA = applyFrameClockToWorld(worldA, sceneA.id(), 45, 10);
    const sampleB = applyFrameClockToWorld(worldB, sceneB.id(), 45, 10);

    expect(sampleA).toEqual(sampleB);
    expect(sampleA.timelineFrame).toBe(55);
    expect(sampleA.compositionTimeSeconds).toBeCloseTo(45 / 30, 12);
    expect(sampleA.timelineTimeSeconds).toBeCloseTo(55 / 30, 12);

    expect(worldA.get(Time)).toEqual(worldB.get(Time));
    expect(store(worldA, Computed).localTime[sceneA.id()]).toBe(55);
    expect(store(worldB, Computed).localTime[sceneB.id()]).toBe(55);
    expect(store(worldA, Computed).localTimeInSeconds[sceneA.id()]).toBe(
      store(worldB, Computed).localTimeInSeconds[sceneB.id()],
    );
  });

  it('matches preview and export time formulas across 24, 25, 30, 60, and 29.97 FPS', () => {
    for (const fps of [24, 25, 30, 60, 29.97]) {
      const clock = createFrameClock({ fps, durationInFrames: 200, workareaStartFrame: 5 });
      const world = track(createRuntimeWorld(`fps-${fps}`));
      world.set(FrameRate, { value: fps });
      const scene = world.spawn(Scene);

      for (const frameIndex of [0, 1, 15, 73]) {
        const sample = clock.sample(frameIndex);
        const applied = applyFrameClockToWorld(world, scene.id(), frameIndex, 5);
        expect(applied).toEqual(sample);

        const seconds = frameIndexToSeconds(sample.timelineFrame, fps);
        expect(sample.timelineTimeSeconds).toBe(seconds);
        expect(secondsToFrameIndex(seconds, fps)).toBe(sample.timelineFrame);
        expect(clock.fromSeconds(frameIndexToSeconds(frameIndex, fps)).frameIndex).toBe(frameIndex);
      }

      expect(clock.clampFrame(-5)).toBe(0);
      expect(clock.clampFrame(500)).toBe(199);
    }
  });

  it('keeps offline playbackSystem + applyFrameClockToWorld independent of Date.now and performance.now', () => {
    let wallMs = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => wallMs);
    vi.spyOn(performance, 'now').mockImplementation(() => wallMs);

    const runOffline = (startWallMs: number) => {
      wallMs = startWallMs;
      const world = track(createRuntimeWorld(`offline-${startWallMs}`));
      world.set(Mode, { value: 'offline-video' });
      world.set(FrameRate, { value: 24 });

      const root = world.get(Root)!;
      const scene = world.spawn(Scene, ChildOf(root));
      scene.add(Playback);
      store(world, Playback).playing[scene.id()] = true;
      store(world, Computed).start[scene.id()] = 0;
      store(world, Computed).end[scene.id()] = 120;
      store(world, Computed).duration[scene.id()] = 120;

      const results: Array<{ frame: number; seconds: number; time: { now: number; delta: number } }> = [];
      for (let frame = 0; frame < 4; frame++) {
        wallMs += (frame + 1) * 12_345;
        applyFrameClockToWorld(world, scene.id(), frame, 12);
        playbackSystem(world);
        results.push({
          frame: store(world, Computed).localTime[scene.id()]!,
          seconds: store(world, Computed).localTimeInSeconds[scene.id()]!,
          time: { ...world.get(Time)! },
        });
      }
      return results;
    };

    const first = runOffline(1_000);
    const second = runOffline(9_999_999);
    expect(first).toEqual(second);
    expect(first.map((r) => r.frame)).toEqual([12, 13, 14, 15]);
  });

  it('rejects invalid FPS values', () => {
    for (const badFps of [0, -30, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => assertValidFps(badFps)).toThrow(RangeError);
      expect(() => frameIndexToSeconds(10, badFps)).toThrow(RangeError);
      expect(() => secondsToFrameIndex(1, badFps)).toThrow(RangeError);
      expect(() => createFrameClockSample(0, badFps)).toThrow(RangeError);
      expect(() => createFrameClock({ fps: badFps })).toThrow(RangeError);
    }
  });
});
