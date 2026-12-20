/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRuntimeWorld } from '../world/create-world';
import { awaitWorldReadiness, createReadinessBarrier, holdRender } from './barrier';
import {
  ReadinessCancelledError,
  ReadinessTimeoutError,
  isReadinessCancelledError,
  retryWithBackoff,
} from './lifecycle';

import type { World } from 'koota';

const worlds: World[] = [];
const track = <T extends World>(world: T): T => (worlds.push(world), world);

afterEach(() => {
  vi.useRealTimers();
  for (const world of worlds.splice(0)) world.destroy();
});

describe('readiness timeout, retry, and cancel lifecycle', () => {
  it('rejects waitUntilReady and awaitWorldReadiness with ReadinessTimeoutError listing pending labels', async () => {
    vi.useFakeTimers();

    const barrier = createReadinessBarrier();
    barrier.hold('Loading Inter font', 'font');
    barrier.hold('Decoding b-roll.mp4', 'media');

    const waiting = barrier.waitUntilReady({ timeoutMs: 250 });
    const assertion = expect(waiting).rejects.toBeInstanceOf(ReadinessTimeoutError);

    await vi.advanceTimersByTimeAsync(250);
    await assertion;
    await expect(waiting).rejects.toMatchObject({
      timeoutMs: 250,
      pendingLabels: ['Loading Inter font', 'Decoding b-roll.mp4'],
    });

    const world = track(createRuntimeWorld('timeout-world'));
    holdRender(world, 'Surface init', 'surface');
    const worldWait = awaitWorldReadiness(world, { timeoutMs: 100 });
    const worldAssertion = expect(worldWait).rejects.toMatchObject({
      timeoutMs: 100,
      pendingLabels: ['Surface init'],
    });
    await vi.advanceTimersByTimeAsync(100);
    await worldAssertion;
  });

  it('retries transient errors up to maxRetries and succeeds on recovery', async () => {
    let attempts = 0;
    const retries: number[] = [];

    const result = await retryWithBackoff(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error(`transient-${attempts}`);
        }
        return 'ok';
      },
      {
        maxRetries: 3,
        baseDelayMs: 1,
        maxDelayMs: 5,
        onRetry: (_err, attempt) => retries.push(attempt),
      },
    );

    expect(result).toBe('ok');
    expect(attempts).toBe(3);
    expect(retries).toEqual([0, 1]);
  });

  it('stops cleanly after maxRetries without infinite looping', async () => {
    let attempts = 0;

    await expect(
      retryWithBackoff(
        async () => {
          attempts += 1;
          throw new Error('always fails');
        },
        { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 2 },
      ),
    ).rejects.toThrow('always fails');

    expect(attempts).toBe(3);
    await expect(
      retryWithBackoff(async () => 'ok', { maxRetries: -1 }),
    ).rejects.toThrow(RangeError);
  });

  it('cancels waitUntilReady, awaitWorldReadiness, and retryWithBackoff via AbortSignal with cleanup', async () => {
    const world = track(createRuntimeWorld('cancel-world'));
    const controller = new AbortController();
    const cleaned = vi.fn();

    holdRender(world, 'Hung media fetch', 'media');
    controller.signal.addEventListener('abort', cleaned, { once: true });

    const pending = awaitWorldReadiness(world, { timeoutMs: 5000, signal: controller.signal });
    controller.abort('user-cancelled');

    await expect(pending).rejects.toBeInstanceOf(ReadinessCancelledError);
    await expect(pending).rejects.toMatchObject({ status: 'cancelled' });
    expect(cleaned).toHaveBeenCalledOnce();

    // Retry also aborts immediately when signal fires during backoff delay.
    vi.useFakeTimers();
    const retryController = new AbortController();
    let retryAttempts = 0;
    const retryPromise = retryWithBackoff(
      async () => {
        retryAttempts += 1;
        throw new Error('temporary');
      },
      { maxRetries: 5, baseDelayMs: 500, signal: retryController.signal },
    );
    const retryAssertion = expect(retryPromise).rejects.toSatisfy((err: unknown) =>
      isReadinessCancelledError(err) && err.status === 'cancelled',
    );

    await Promise.resolve();
    retryController.abort();
    await retryAssertion;
    expect(retryAttempts).toBe(1);
  });
});
