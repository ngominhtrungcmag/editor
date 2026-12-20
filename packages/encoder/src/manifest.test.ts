/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('DOMMatrix', class {}));

import { createCompositionDefinition, resolveDynamicMetadata } from '@orbital/runtime';

import {
  RENDER_MANIFEST_VERSION,
  createProgressEvent,
  createProgressQueue,
  createRenderManifest,
} from './manifest';
import type { EncoderProgress } from './types';

describe('render progress and render manifest', () => {
  it('delivers all progress events in strict FIFO order without dropping on slow async consumers', async () => {
    const received: EncoderProgress[] = [];
    const queue = createProgressQueue<EncoderProgress>(async (event) => {
      await new Promise((resolve) => setTimeout(resolve, 4));
      received.push(event);
    });

    for (let i = 1; i <= 10; i++) {
      queue.push(createProgressEvent(i, 10, i === 10 ? 'completed' : 'running', performance.now() - 10));
    }

    expect(queue.pendingCount()).toBeGreaterThan(0);
    await queue.flush();

    expect(queue.pendingCount()).toBe(0);
    expect(received).toHaveLength(10);
    expect(received.map((e) => e.completed)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(received[9]!.status).toBe('completed');
    expect(received[9]!.percentage).toBe(100);
  });

  it('computes progress fields accurately across edge and running states', () => {
    const emptyRunning = createProgressEvent(0, 0, 'running');
    expect(emptyRunning).toMatchObject({
      total: 0,
      progress: 0,
      completed: 0,
      percentage: 0,
      status: 'running',
    });

    const emptyDone = createProgressEvent(0, 0, 'completed');
    expect(emptyDone.percentage).toBe(100);

    const mid = createProgressEvent(3, 12, 'running', performance.now() - 100);
    expect(mid).toMatchObject({
      total: 12,
      progress: 3,
      completed: 3,
      percentage: 25,
      status: 'running',
    });
    expect(mid.remaining).toBeInstanceOf(Date);
    expect(mid.remaining.getTime()).toBeGreaterThanOrEqual(0);
  });

  it('creates versioned RenderManifest for completed, cancelled, and failed outcomes', () => {
    const composition = createCompositionDefinition({
      id: 'OrbitalBasic',
      width: 1280,
      height: 720,
      fps: 30,
      durationInFrames: 90,
      inputProps: { title: 'Hello', accent: '#6E56CF' },
      assets: { version: 1, folders: ['images'], assets: [] },
    });

    const completed = createRenderManifest({
      composition,
      output: {
        format: 'mp4',
        codec: 'avc',
        width: 1280,
        height: 720,
        fps: 30,
        framesRendered: 90,
        status: 'completed',
        path: '/tmp/out.mp4',
        sizeBytes: 102400,
      },
    });
    expect(completed.version).toBe(RENDER_MANIFEST_VERSION);
    expect(completed.props).toEqual({ title: 'Hello', accent: '#6E56CF' });
    expect(completed.assets).toEqual(composition.assets);
    expect(completed.output.status).toBe('completed');
    expect(completed.errors).toEqual([]);

    const cancelled = createRenderManifest({
      composition,
      output: {
        format: 'mp4',
        codec: 'avc',
        width: 1280,
        height: 720,
        fps: 30,
        framesRendered: 12,
        status: 'cancelled',
      },
    });
    expect(cancelled.output.status).toBe('cancelled');
    expect(cancelled.output.framesRendered).toBe(12);

    const failed = createRenderManifest({
      composition,
      output: {
        format: 'mp4',
        codec: 'avc',
        width: 1280,
        height: 720,
        fps: 30,
        framesRendered: 5,
        status: 'failed',
      },
      errors: [{ code: 'RENDER_ERROR', message: 'Encoder failure', details: { frame: 5 } }],
    });
    expect(failed.output.status).toBe('failed');
    expect(failed.errors).toHaveLength(1);
    expect(failed.errors[0]!.code).toBe('RENDER_ERROR');
  });

  it('records resolved inputProps and dynamic metadata in RenderManifest', async () => {
    const baseComposition = createCompositionDefinition({
      id: 'OrbitalDynamic',
      width: 1280,
      height: 720,
      fps: 30,
      durationInFrames: 90,
      inputProps: { headline: 'Default', slideCount: 2 },
      assets: { version: 1, folders: [], assets: [] },
    });

    const resolvedComposition = await resolveDynamicMetadata(baseComposition, {
      inputProps: { headline: 'From JSON', slideCount: 4 },
      resolveMetadata: async (props) => {
        const record = props as { headline: string; slideCount: number };
        return {
          width: 1080,
          height: 1920,
          fps: 60,
          durationInFrames: record.slideCount * 60,
          inputProps: { ...record, resolved: true },
        };
      },
    });

    const manifest = createRenderManifest({
      composition: resolvedComposition,
      output: {
        format: 'mp4',
        codec: 'avc',
        width: resolvedComposition.width,
        height: resolvedComposition.height,
        fps: resolvedComposition.fps,
        framesRendered: resolvedComposition.durationInFrames,
        status: 'completed',
      },
    });

    expect(manifest.props).toEqual({
      headline: 'From JSON',
      slideCount: 4,
      resolved: true,
    });
    expect(manifest.composition.width).toBe(1080);
    expect(manifest.composition.height).toBe(1920);
    expect(manifest.composition.fps).toBe(60);
    expect(manifest.composition.durationInFrames).toBe(240);
  });
});
