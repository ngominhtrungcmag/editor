/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubGlobal('DOMMatrix', class {});
});

import {
  ChildOf,
  Computed,
  Playback,
  Root,
  Scene,
  createCompositionDefinition,
  holdRender,
  store,
  type PlayerState,
} from '@orbital/runtime';

vi.mock('@/lib/db', () => ({}));
vi.mock('animejs', () => ({ cubicBezier: vi.fn(), spring: vi.fn(), steps: vi.fn() }));
vi.mock('somoto', () => ({ toast: { error: vi.fn() } }));

afterEach(() => {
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

describe('CompositionPlayer canvas & scrubber integration', () => {
  it('syncs timeline scrub with player.currentFrame and world Computed.localTime', async () => {
    stubBrowserGlobals();
    const { createEngine } = await import('./create-engine');
    const { createTimelineController } = await import('./timeline/controller');
    const { TimelineSurface } = await import('./timeline/surface');

    const engine = createEngine('scrub-sync', { audioContext: {} as AudioContext });
    try {
      const root = engine.world.get(Root)!;
      const scene = engine.world.spawn(Scene, ChildOf(root), Playback);
      engine.setComposition(
        createCompositionDefinition({
          id: 'ScrubScene',
          width: 1280,
          height: 720,
          fps: 30,
          durationInFrames: 120,
          inputProps: {},
          assets: { version: 1, folders: [], assets: [] },
        }),
      );

      // Provide minimal TimelineSurface canvas for clientToFrame calculation
      engine.world.set(TimelineSurface, {
        ...engine.world.get(TimelineSurface)!,
        canvas: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 200 }) } as unknown as HTMLCanvasElement,
      });

      const controller = createTimelineController(engine.world, engine.player);

      const sample = controller.seekToFrame(45);
      expect(sample?.timelineFrame).toBe(45);
      expect(engine.player.getState().currentFrame).toBe(45);
      expect(store(engine.world, Computed).localTime[scene.id()]).toBe(45);

      const scrubbed = controller.scrubToClientX(600);
      expect(scrubbed).not.toBeNull();
      expect(engine.player.getState().currentFrame).toBe(scrubbed!.frameIndex);
      expect(store(engine.world, Computed).localTime[scene.id()]).toBe(scrubbed!.timelineFrame);
    } finally {
      engine.dispose();
    }
  });

  it('transitions playbackState cleanly on play, pause, togglePlay, and seek', async () => {
    stubBrowserGlobals();
    const { createEngine } = await import('./create-engine');
    const { createTimelineController } = await import('./timeline/controller');

    const engine = createEngine('playback-sync', { audioContext: {} as AudioContext });
    try {
      const root = engine.world.get(Root)!;
      engine.world.spawn(Scene, ChildOf(root), Playback);
      engine.setComposition(
        createCompositionDefinition({
          id: 'PlayScene',
          width: 1280,
          height: 720,
          fps: 30,
          durationInFrames: 90,
          inputProps: {},
          assets: { version: 1, folders: [], assets: [] },
        }),
      );

      const controller = createTimelineController(engine.world, engine.player);
      const states: string[] = [];
      const unsub = engine.player.subscribe((s) => states.push(s.playbackState));

      expect(controller.getPlayerState()?.playbackState).toBe('idle');
      controller.play();
      controller.pause();
      controller.togglePlay();
      controller.seekToFrame(12);
      unsub();

      expect(states).toEqual(['playing', 'paused', 'playing', 'playing']);
      expect(engine.player.getState().currentFrame).toBe(12);
    } finally {
      engine.dispose();
    }
  });

  it('surfaces buffering and error states to player subscribers when barriers hold or fail', async () => {
    stubBrowserGlobals();
    const { createEngine } = await import('./create-engine');

    const engine = createEngine('canvas-overlay-state', { audioContext: {} as AudioContext });
    try {
      const observed: PlayerState[] = [];
      const unsub = engine.player.subscribe((state) => observed.push(state));

      const hold = holdRender(engine.world, 'Loading Inter font', 'font');
      engine.player.refreshReadiness();
      expect(observed.at(-1)?.buffering).toBe(true);
      expect(observed.at(-1)?.error).toBeNull();

      hold.fail(new Error('Font load failed'));
      engine.player.refreshReadiness();
      expect(observed.at(-1)?.buffering).toBe(false);
      expect(observed.at(-1)?.error).toMatchObject({
        code: 'FONT_UNAVAILABLE',
        field: 'Loading Inter font',
      });

      unsub();
    } finally {
      engine.dispose();
    }
  });
});
