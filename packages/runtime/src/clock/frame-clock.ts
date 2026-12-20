/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { World } from 'koota';

import { Computed, FrameRate, Time } from '../traits';
import { store } from '../world/store';

export type FrameClockSample = {
  frameIndex: number;
  timelineFrame: number;
  fps: number;
  frameDurationSeconds: number;
  frameDurationMs: number;
  compositionTimeSeconds: number;
  timelineTimeSeconds: number;
  clockNowMs: number;
};

export type FrameClockOptions = {
  fps: number;
  durationInFrames?: number;
  workareaStartFrame?: number;
};

/** Validates that `fps` is a positive finite number. */
export function assertValidFps(fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(`fps must be a positive finite number, got ${String(fps)}`);
  }
  return fps;
}

/** Converts a frame index to seconds using the canonical composition clock formula. */
export function frameIndexToSeconds(frameIndex: number, fps: number): number {
  return frameIndex / assertValidFps(fps);
}

/** Converts seconds to the nearest frame index at `fps`. */
export function secondsToFrameIndex(seconds: number, fps: number): number {
  return Math.round(seconds * assertValidFps(fps));
}

/** Computes a deterministic clock sample for `(frameIndex, fps, workareaStartFrame)`. */
export function createFrameClockSample(
  frameIndex: number,
  fps: number,
  workareaStartFrame = 0,
): FrameClockSample {
  const validFps = assertValidFps(fps);
  const timelineFrame = workareaStartFrame + frameIndex;
  const frameDurationSeconds = 1 / validFps;
  const frameDurationMs = frameDurationSeconds * 1000;
  const compositionTimeSeconds = frameIndex / validFps;
  const timelineTimeSeconds = timelineFrame / validFps;
  const clockNowMs = timelineTimeSeconds * 1000;

  return {
    frameIndex,
    timelineFrame,
    fps: validFps,
    frameDurationSeconds,
    frameDurationMs,
    compositionTimeSeconds,
    timelineTimeSeconds,
    clockNowMs,
  };
}

/** Applies a deterministic frame clock sample directly to the scene and world `Time` trait. */
export function applyFrameClockToWorld(
  world: World,
  sceneId: number,
  frameIndex: number,
  workareaStartFrame = 0,
): FrameClockSample {
  const fps = assertValidFps(world.get(FrameRate)?.value ?? 30);
  const sample = createFrameClockSample(frameIndex, fps, workareaStartFrame);
  const computed = store(world, Computed);

  computed.localTimeInSeconds[sceneId] = sample.timelineTimeSeconds;
  computed.localTime[sceneId] = sample.timelineFrame;
  world.set(Time, { delta: sample.frameDurationMs, now: sample.clockNowMs });

  return sample;
}

/** Creates a deterministic frame clock bound to a fixed `fps` and optional bounds. */
export function createFrameClock(options: FrameClockOptions) {
  const fps = assertValidFps(options.fps);
  const workareaStartFrame = options.workareaStartFrame ?? 0;
  const durationInFrames = options.durationInFrames;
  const frameDurationSeconds = 1 / fps;
  const frameDurationMs = frameDurationSeconds * 1000;

  const sample = (frameIndex: number): FrameClockSample =>
    createFrameClockSample(frameIndex, fps, workareaStartFrame);

  const fromSeconds = (seconds: number): FrameClockSample =>
    createFrameClockSample(secondsToFrameIndex(seconds, fps), fps, workareaStartFrame);

  const clampFrame = (frameIndex: number): number => {
    const rounded = Math.round(frameIndex);
    if (durationInFrames !== undefined) {
      return Math.max(0, Math.min(durationInFrames - 1, rounded));
    }
    return Math.max(0, rounded);
  };

  return {
    fps,
    workareaStartFrame,
    durationInFrames,
    frameDurationSeconds,
    frameDurationMs,
    sample,
    fromSeconds,
    clampFrame,
  };
}
