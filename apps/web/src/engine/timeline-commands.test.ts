/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubGlobal('DOMMatrix', class {});
});

import {
  ChildOf,
  Playback,
  Root,
  Scene,
  createCompositionDefinition,
  restoreTimelineState,
  serializeTimelineState,
} from '@orbital/runtime';

vi.mock('@/lib/db', () => ({ loadProjectBundle: vi.fn() }));
vi.mock('animejs', () => ({ cubicBezier: vi.fn(), spring: vi.fn(), steps: vi.fn() }));
vi.mock('somoto', () => ({ toast: { error: vi.fn() } }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubBrowserGlobals() {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', { activeElement: null, fonts: new EventTarget(), visibilityState: 'visible' });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal('DOMMatrix', class {});
  vi.stubGlobal('DOMRect', class {});
  vi.stubGlobal('Path2D', class {});
  vi.stubGlobal('HTMLInputElement', class {});
  vi.stubGlobal('HTMLTextAreaElement', class {});
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('HTMLCanvasElement', class {});
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
}

describe('Engine timeline commands & composition capture', () => {
  it('executes add-track and add-item, supports undoTimeline/redoTimeline, monotonic revision, and serialize/restore', async () => {
    stubBrowserGlobals();
    const { createEngine } = await import('./create-engine');

    const engine = createEngine('timeline-commands-test', { audioContext: {} as AudioContext });
    try {
      engine.setComposition(
        createCompositionDefinition({
          id: 'TimelineScene',
          width: 1920,
          height: 1080,
          fps: 24,
          durationInFrames: 240,
          inputProps: {},
          assets: { version: 1, folders: [], assets: [] },
        }),
      );

      const initial = engine.getTimelineState();
      expect(initial.revision).toBe(0);
      expect(initial.timebase).toEqual({ fpsNum: 24, fpsDen: 1 });
      expect(initial.durationInFrames).toBe(240);
      expect(engine.timelineCommands.canUndo()).toBe(false);
      expect(engine.timelineCommands.canRedo()).toBe(false);

      const revisions: number[] = [];
      const unsub = engine.timelineCommands.subscribe((event) => {
        revisions.push(event.revision);
      });

      const trackRes = engine.executeTimelineCommand({
        type: 'add-track',
        track: { id: 'track-video-1', name: 'Video 1', kind: 'video', order: 0 },
      });
      expect(trackRes.ok).toBe(true);
      expect(trackRes.revision).toBe(1);

      const itemRes = engine.executeTimelineCommand({
        type: 'add-item',
        item: {
          id: 'clip-1',
          trackId: 'track-video-1',
          type: 'video',
          name: 'Intro Clip',
          timing: { startFrame: 12, durationInFrames: 48 },
        },
      });
      expect(itemRes.ok).toBe(true);
      expect(itemRes.revision).toBe(2);
      expect(engine.getTimelineState().items).toHaveLength(1);
      expect(engine.timelineCommands.canUndo()).toBe(true);

      const undoRes = engine.undoTimeline();
      expect(undoRes.ok).toBe(true);
      expect(undoRes.revision).toBe(3);
      expect(engine.getTimelineState().items).toHaveLength(0);
      expect(engine.getTimelineState().tracks).toHaveLength(1);
      expect(engine.timelineCommands.canRedo()).toBe(true);

      const redoRes = engine.redoTimeline();
      expect(redoRes.ok).toBe(true);
      expect(redoRes.revision).toBe(4);
      expect(engine.getTimelineState().items).toHaveLength(1);
      expect(revisions).toEqual([1, 2, 3, 4]);
      unsub();

      const serialized = serializeTimelineState(engine.getTimelineState());
      const restored = restoreTimelineState(serialized);
      expect(restored).toEqual(engine.getTimelineState());
    } finally {
      engine.dispose();
    }
  });

  it('exposes the canonical marker state and command executor to the timeline surface', async () => {
    stubBrowserGlobals();
    const { createEngine } = await import('./create-engine');
    const { TimelineSurface } = await import('./timeline/surface');

    const engine = createEngine('timeline-marker-surface-test', { audioContext: {} as AudioContext });
    try {
      engine.setComposition(createCompositionDefinition({
        id: 'MarkerScene',
        width: 1920,
        height: 1080,
        fps: 30,
        durationInFrames: 120,
        inputProps: {},
        assets: { version: 1, folders: [], assets: [] },
      }));

      const surface = engine.world.get(TimelineSurface)!;
      expect(surface.timelineState?.().markers).toEqual([]);
      expect(surface.executeTimelineCommand).toBeTypeOf('function');

      const added = surface.executeTimelineCommand!({
        type: 'add-event',
        event: { id: 'beat-1', frame: 20, label: 'Beat 1', kind: 'event', source: 'agent' },
      });
      expect(added.ok).toBe(true);
      expect(surface.timelineState?.().markers[0]).toMatchObject({ id: 'beat-1', frame: 20 });

      const moved = surface.executeTimelineCommand!({ type: 'move-marker', markerId: 'beat-1', frame: 0 });
      expect(moved.ok).toBe(true);
      expect(surface.timelineState?.().markers[0]?.frame).toBe(0);
      expect(engine.timelineCommands.canUndo()).toBe(true);
    } finally {
      engine.dispose();
    }
  });

  it('delegates captureCompositionThumbnail and captureCompositionFilmstrip through engine.player with deterministic frame samples', async () => {
    stubBrowserGlobals();
    const { createEngine } = await import('./create-engine');
    const { captureCompositionThumbnail, captureCompositionFilmstrip } = await import('./capture');

    const engine = createEngine('capture-delegation-test', { audioContext: {} as AudioContext });
    try {
      const root = engine.world.get(Root)!;
      engine.world.spawn(Scene, ChildOf(root), Playback);
      engine.setComposition(
        createCompositionDefinition({
          id: 'CaptureScene',
          width: 1280,
          height: 720,
          fps: 30,
          durationInFrames: 120,
          inputProps: {},
          assets: { version: 1, folders: [], assets: [] },
        }),
      );

      const seekSpy = vi.spyOn(engine.player, 'seek');

      const thumb = await captureCompositionThumbnail(engine.player, {
        frameIndex: 45,
      });

      expect(seekSpy).toHaveBeenCalledTimes(1);
      expect(seekSpy).toHaveBeenCalledWith(45);
      expect(engine.player.getState().currentFrame).toBe(45);
      expect(thumb).toMatchObject({
        compositionId: 'CaptureScene',
        frameIndex: 45,
        timeSeconds: 1.5,
        width: 1280,
        height: 720,
        fps: 30,
      });
      expect(thumb.data.frameIndex).toBe(45);
      expect(thumb.data.compositionTimeSeconds).toBe(1.5);

      seekSpy.mockClear();
      const renderOrder: number[] = [];
      const strip = await captureCompositionFilmstrip(engine.player, {
        frames: [60, 0, 30, 0],
        renderFrame: (sample, comp) => {
          renderOrder.push(sample.frameIndex);
          return `${comp.id}@${sample.frameIndex}:${sample.compositionTimeSeconds}`;
        },
      });

      // Deduplicated ascending seek order, returned in requested order
      expect(seekSpy.mock.calls.map((args) => args[0])).toEqual([0, 30, 60]);
      expect(renderOrder).toEqual([0, 30, 60]);
      expect(strip.compositionId).toBe('CaptureScene');
      expect(strip.frames.map((frame) => frame.data)).toEqual([
        'CaptureScene@60:2',
        'CaptureScene@0:0',
        'CaptureScene@30:1',
        'CaptureScene@0:0',
      ]);
    } finally {
      engine.dispose();
    }
  });
});
