/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it } from 'vitest';

import { FramePromises, Readiness } from '../traits/world';
import { createRuntimeWorld } from '../world/create-world';
import {
  ReadinessBarrierError,
  awaitWorldReadiness,
  createReadinessBarrier,
  ensureReadinessBarrier,
  holdRender,
} from './barrier';

import type { World } from 'koota';

const worlds: World[] = [];
const track = <T extends World>(world: T): T => (worlds.push(world), world);

afterEach(() => {
  for (const world of worlds.splice(0)) world.destroy();
});

describe('readiness barrier', () => {
  it('requires a non-empty label and records categories', () => {
    const barrier = createReadinessBarrier();
    expect(() => barrier.hold('')).toThrow(/non-empty/);
    expect(() => barrier.hold('   ')).toThrow(/non-empty/);

    const font = barrier.hold('Loading Inter font', 'font');
    const media = barrier.hold('Decoding clip.mp4', 'media');
    const data = barrier.hold('Fetching captions', 'async-data');
    const surface = barrier.hold('Initializing WebGPU surface', 'surface');

    expect(barrier.hasPending()).toBe(true);
    expect(barrier.getPending().map((e) => [e.label, e.category])).toEqual([
      ['Loading Inter font', 'font'],
      ['Decoding clip.mp4', 'media'],
      ['Fetching captions', 'async-data'],
      ['Initializing WebGPU surface', 'surface'],
    ]);

    font.release();
    media.release();
    data.release();
    surface.release();
    expect(barrier.hasPending()).toBe(false);
  });

  it('blocks waitUntilReady until all held barriers release, including nested holds', async () => {
    const barrier = createReadinessBarrier();
    const first = barrier.hold('First asset', 'media');

    let settled = false;
    const waiting = barrier.waitUntilReady().then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);

    // Add a second hold before releasing the first.
    const second = barrier.hold('Chained font', 'font');
    first.release();

    await Promise.resolve();
    expect(settled).toBe(false);
    expect(barrier.getPending()).toHaveLength(1);

    second.release();
    await waiting;
    expect(settled).toBe(true);
  });

  it('rejects waitUntilReady and awaitWorldReadiness with ReadinessBarrierError preserving cause', async () => {
    const world = track(createRuntimeWorld('barrier-fail'));
    const rootCause = new Error('Network 404');
    const hold = holdRender(world, 'Loading hero.mp4', 'media');

    const pending = awaitWorldReadiness(world);
    hold.fail(rootCause);

    await expect(pending).rejects.toBeInstanceOf(ReadinessBarrierError);
    await expect(pending).rejects.toMatchObject({
      label: 'Loading hero.mp4',
      category: 'media',
      handleId: hold.id,
      cause: rootCause,
    });
    expect(ensureReadinessBarrier(world).getFailures()).toHaveLength(1);
  });

  it('treats duplicate release or fail calls after settlement as no-ops', async () => {
    const barrier = createReadinessBarrier();
    const hold = barrier.hold('Single hold', 'async-data');

    hold.release();
    hold.release();
    hold.fail(new Error('Too late'));

    await expect(barrier.waitUntilReady()).resolves.toBeUndefined();
    expect(barrier.getFailures()).toEqual([]);

    const failing = barrier.hold('Failing hold', 'surface');
    failing.fail(new Error('GPU lost'));
    failing.release();

    await expect(barrier.waitUntilReady()).rejects.toBeInstanceOf(ReadinessBarrierError);
  });

  it('awaits both legacy FramePromises and Readiness barrier in awaitWorldReadiness', async () => {
    const world = track(createRuntimeWorld('mixed-readiness'));
    const order: string[] = [];

    let resolveFramePromise!: () => void;
    const framePromise = new Promise<void>((res) => {
      resolveFramePromise = () => {
        order.push('frame-promise');
        res();
      };
    });
    world.set(FramePromises, { list: [framePromise] });

    const hold = holdRender(world, 'Surface warmup', 'surface');
    const readyPromise = awaitWorldReadiness(world).then(() => {
      order.push('ready');
    });

    resolveFramePromise();
    await Promise.resolve();
    expect(order).toEqual(['frame-promise']);
    expect(world.get(Readiness)?.hasPending()).toBe(true);

    hold.release();
    await readyPromise;
    expect(order).toEqual(['frame-promise', 'ready']);
    expect(world.get(FramePromises)?.list).toEqual([]);
  });
});
