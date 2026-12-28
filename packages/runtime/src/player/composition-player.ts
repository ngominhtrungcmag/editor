/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { Entity, World } from 'koota';

import { MAX_CAMERA_ZOOM, MIN_CAMERA_ZOOM } from '../constants';
import {
  applyFrameClockToWorld,
  createFrameClockSample,
  secondsToFrameIndex,
  type FrameClockSample,
} from '../clock';
import {
  applyCompositionToWorld,
  extractCompositionDefinition,
  type CompositionDefinition,
  type CompositionErrorState,
} from '../contract';
import { clamp } from '../math/common';
import { getActiveEntity } from '../actions/frame';
import { startPlayback, stopPlayback } from '../actions/playback';
import { isScene } from '../queries/predicates';
import {
  collectWorldReadinessDiagnostics,
  type WorldReadinessDiagnostics,
} from '../readiness';
import { Camera, Composition, Computed, FrameRate, Playback, Root } from '../traits';
import { childrenOf } from '../world/children';
import { store } from '../world/store';

export type PlaybackState = 'idle' | 'playing' | 'paused';

export type ViewportState = {
  zoom: number;
  panX: number;
  panY: number;
};

export type PlayerState = {
  composition: CompositionDefinition | null;
  currentFrame: number;
  fps: number;
  durationInFrames: number;
  playbackState: PlaybackState;
  buffering: boolean;
  readiness: WorldReadinessDiagnostics;
  error: CompositionErrorState | null;
  selectedNodeId: string | null;
  viewport: ViewportState;
};

export type PlayerListener = (state: PlayerState) => void;

export type CompositionPlayerOptions = {
  world: World;
  scene?: Entity;
  composition?: CompositionDefinition;
  /**
   * Optional input props override for an embeddable player variant. The
   * override is copied into the bound composition and never mutates the
   * caller's definition.
   */
  inputProps?: unknown;
  /**
   * Host hook for remounting a source project after input props change. The
   * runtime updates the composition contract and invokes this callback, but
   * deliberately does not depend on a DOM, Solid, or Electron host.
   */
  onInputPropsChange?: (inputProps: unknown, composition: CompositionDefinition) => void;
  workareaStartFrame?: number;
  initialViewport?: Partial<ViewportState>;
};

export interface CompositionPlayer {
  getState(): PlayerState;
  subscribe(listener: PlayerListener): () => void;
  setComposition(composition: CompositionDefinition): CompositionDefinition;
  /** Returns the input props used by the current composition variant. */
  getInputProps(): unknown;
  /** Updates the current composition variant without mutating the old definition. */
  setInputProps(inputProps: unknown): CompositionDefinition;
  seek(frameIndex: number): FrameClockSample;
  seekTime(seconds: number): FrameClockSample;
  step(deltaFrames?: number): FrameClockSample;
  play(): void;
  pause(): void;
  togglePlay(): void;
  selectNode(nodeId: string | null): void;
  setViewport(patch: Partial<ViewportState>): ViewportState;
  setZoom(zoom: number): ViewportState;
  setError(error: CompositionErrorState | null): void;
  refreshReadiness(): WorldReadinessDiagnostics;
  getClockSample(frameIndex?: number): FrameClockSample;
  dispose(): void;
}

function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return clamp(zoom, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM);
}

/** Creates a shared CompositionPlayer backed by the world's canonical clock and readiness state. */
export function createCompositionPlayer(options: CompositionPlayerOptions): CompositionPlayer {
  const { world, workareaStartFrame = 0 } = options;
  const listeners = new Set<PlayerListener>();

  if (options.composition !== undefined) {
    const composition = options.inputProps === undefined
      ? options.composition
      : { ...options.composition, inputProps: options.inputProps };
    applyCompositionToWorld(world, composition);
  } else if (options.inputProps !== undefined) {
    const bound = world.get(Composition);
    if (bound) applyCompositionToWorld(world, { ...bound, inputProps: options.inputProps });
  }

  const stageCamera = world.get(Root)?.get(Camera);
  let viewport: ViewportState = {
    zoom: clampZoom(options.initialViewport?.zoom ?? stageCamera?.a ?? 1),
    panX: Number.isFinite(options.initialViewport?.panX)
      ? options.initialViewport!.panX!
      : (stageCamera?.e ?? 0),
    panY: Number.isFinite(options.initialViewport?.panY)
      ? options.initialViewport!.panY!
      : (stageCamera?.f ?? 0),
  };

  let currentFrame = 0;
  let playbackState: PlaybackState = 'idle';
  let selectedNodeId: string | null = null;
  let explicitError: CompositionErrorState | null = null;
  let disposed = false;

  const resolveScene = (): Entity | null => {
    if (options.scene && options.scene.isAlive()) return options.scene;
    const active = getActiveEntity(world);
    if (active) return active;
    const root = world.get(Root);
    return root ? childrenOf(world, root).find(isScene) ?? null : null;
  };

  const resolveComposition = (): CompositionDefinition | null => {
    const bound = world.get(Composition);
    if (bound) return bound;
    const scene = resolveScene();
    if (!scene) return null;
    const extracted = extractCompositionDefinition(world, scene);
    return extracted.ok ? extracted.value : null;
  };

  const getFps = (): number => resolveComposition()?.fps ?? world.get(FrameRate)?.value ?? 30;

  const getDuration = (): number => {
    const comp = resolveComposition();
    if (comp) return comp.durationInFrames;
    const scene = resolveScene();
    if (!scene) return 0;
    const computed = store(world, Computed);
    return computed.duration[scene.id()] || computed.end[scene.id()] || 0;
  };

  const clampFrame = (frameIndex: number): number => {
    const rounded = Number.isFinite(frameIndex) ? Math.round(frameIndex) : 0;
    const duration = getDuration();
    if (duration > 0) {
      return clamp(rounded, 0, duration - 1);
    }
    return Math.max(0, rounded);
  };

  const buildError = (
    comp: CompositionDefinition | null,
    readiness: WorldReadinessDiagnostics,
  ): CompositionErrorState | null => {
    if (explicitError) return explicitError;
    if (readiness.hasErrors) {
      const firstIssue = readiness.items.find(
        (item) => item.status === 'failed' || item.status === 'missing',
      );
      return {
        code: firstIssue?.category === 'font' ? 'FONT_UNAVAILABLE' : 'ASSET_UNAVAILABLE',
        message: firstIssue?.message ?? 'Readiness check failed',
        recoverable: true,
        ...(firstIssue?.barrier || firstIssue?.asset
          ? { field: firstIssue.barrier ?? firstIssue.asset }
          : {}),
        details: firstIssue,
      };
    }
    return comp?.error ?? null;
  };

  const getState = (): PlayerState => {
    const composition = resolveComposition();
    const readiness = collectWorldReadinessDiagnostics(world);
    return {
      composition,
      currentFrame,
      fps: getFps(),
      durationInFrames: getDuration(),
      playbackState,
      buffering: readiness.isBuffering,
      readiness,
      error: buildError(composition, readiness),
      selectedNodeId,
      viewport: { ...viewport },
    };
  };

  const notify = (): void => {
    if (disposed) return;
    const state = getState();
    for (const listener of [...listeners]) {
      listener(state);
    }
  };

  const subscribe = (listener: PlayerListener): (() => void) => {
    if (disposed) return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const setComposition = (composition: CompositionDefinition): CompositionDefinition => {
    const valid = applyCompositionToWorld(world, composition);
    currentFrame = clampFrame(currentFrame);
    notify();
    return valid;
  };

  const getInputProps = (): unknown => resolveComposition()?.inputProps;

  const setInputProps = (inputProps: unknown): CompositionDefinition => {
    const current = resolveComposition();
    if (!current) throw new Error('Cannot set input props before a composition is loaded.');
    const next = setComposition({ ...current, inputProps });
    options.onInputPropsChange?.(next.inputProps, next);
    return next;
  };

  const seek = (frameIndex: number): FrameClockSample => {
    const clamped = clampFrame(frameIndex);
    currentFrame = clamped;
    const scene = resolveScene();
    const sample = scene
      ? applyFrameClockToWorld(world, scene.id(), clamped, workareaStartFrame)
      : createFrameClockSample(clamped, getFps(), workareaStartFrame);
    notify();
    return sample;
  };

  const seekTime = (seconds: number): FrameClockSample => {
    const frameIndex = secondsToFrameIndex(Number.isFinite(seconds) ? seconds : 0, getFps());
    return seek(frameIndex);
  };

  const step = (deltaFrames = 1): FrameClockSample => seek(currentFrame + deltaFrames);

  const syncWorldPlayback = (playing: boolean): void => {
    const scene = resolveScene();
    if (!scene || !scene.has(Playback)) return;
    if (playing) startPlayback(world, scene);
    else stopPlayback(world, scene);
  };

  const play = (): void => {
    if (playbackState === 'playing') return;
    playbackState = 'playing';
    syncWorldPlayback(true);
    notify();
  };

  const pause = (): void => {
    if (playbackState === 'paused') return;
    playbackState = 'paused';
    syncWorldPlayback(false);
    notify();
  };

  const togglePlay = (): void => {
    if (playbackState === 'playing') pause();
    else play();
  };

  const selectNode = (nodeId: string | null): void => {
    if (selectedNodeId === nodeId) return;
    selectedNodeId = nodeId;
    notify();
  };

  const setViewport = (patch: Partial<ViewportState>): ViewportState => {
    viewport = {
      zoom: patch.zoom !== undefined ? clampZoom(patch.zoom) : viewport.zoom,
      panX: patch.panX !== undefined && Number.isFinite(patch.panX) ? patch.panX : viewport.panX,
      panY: patch.panY !== undefined && Number.isFinite(patch.panY) ? patch.panY : viewport.panY,
    };
    const root = world.get(Root);
    if (root && root.has(Camera)) {
      const currentCam = root.get(Camera)!;
      root.set(Camera, {
        ...currentCam,
        a: viewport.zoom,
        d: viewport.zoom,
        e: viewport.panX,
        f: viewport.panY,
      });
    }
    notify();
    return { ...viewport };
  };

  const setZoom = (zoom: number): ViewportState => setViewport({ zoom });

  const setError = (error: CompositionErrorState | null): void => {
    explicitError = error;
    notify();
  };

  const refreshReadiness = (): WorldReadinessDiagnostics => {
    const readiness = collectWorldReadinessDiagnostics(world);
    notify();
    return readiness;
  };

  const getClockSample = (frameIndex = currentFrame): FrameClockSample =>
    createFrameClockSample(clampFrame(frameIndex), getFps(), workareaStartFrame);

  const dispose = (): void => {
    if (disposed) return;
    if (playbackState === 'playing') {
      playbackState = 'paused';
      syncWorldPlayback(false);
    }
    disposed = true;
    listeners.clear();
  };

  return {
    getState,
    subscribe,
    setComposition,
    getInputProps,
    setInputProps,
    seek,
    seekTime,
    step,
    play,
    pause,
    togglePlay,
    selectNode,
    setViewport,
    setZoom,
    setError,
    refreshReadiness,
    getClockSample,
    dispose,
  };
}
