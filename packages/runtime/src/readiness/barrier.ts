/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { World } from 'koota';

import { FramePromises, Readiness } from '../traits/world';
import {
  ReadinessCancelledError,
  raceWithLifecycle,
  type WaitUntilReadyOptions,
} from './lifecycle';

export type ReadinessCategory = 'font' | 'media' | 'async-data' | 'surface' | 'other';

export type ReadinessHandleState = 'pending' | 'released' | 'failed';

export class ReadinessBarrierError extends Error {
  readonly label: string;
  readonly category: ReadinessCategory;
  readonly handleId: string;

  constructor(
    handleId: string,
    label: string,
    category: ReadinessCategory,
    cause: unknown,
  ) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`Readiness barrier "${label}" (${category}) failed: ${reason}`, { cause });
    this.name = 'ReadinessBarrierError';
    this.handleId = handleId;
    this.label = label;
    this.category = category;
  }
}

export type ReadinessEntry = {
  id: string;
  label: string;
  category: ReadinessCategory;
  state: ReadinessHandleState;
  error?: ReadinessBarrierError;
};

export type ReadinessHandle = {
  readonly id: string;
  readonly label: string;
  readonly category: ReadinessCategory;
  release(): void;
  fail(reason: unknown): void;
};

export interface ReadinessBarrier {
  hold(label: string, category?: ReadinessCategory): ReadinessHandle;
  release(id: string): void;
  fail(id: string, reason: unknown): void;
  hasPending(): boolean;
  getPending(): ReadinessEntry[];
  getFailures(): ReadinessEntry[];
  getEntries(): ReadinessEntry[];
  waitUntilReady(options?: WaitUntilReadyOptions): Promise<void>;
  clearSettled(): void;
  reset(): void;
}

type Waiter = {
  resolve: () => void;
  reject: (error: ReadinessBarrierError) => void;
};

/** Creates a labeled readiness barrier supporting hold, release, fail, and awaiting. */
export function createReadinessBarrier(): ReadinessBarrier {
  let nextId = 0;
  const entries = new Map<string, ReadinessEntry>();
  const waiters = new Set<Waiter>();

  const firstFailure = (): ReadinessBarrierError | undefined => {
    for (const entry of entries.values()) {
      if (entry.state === 'failed' && entry.error) return entry.error;
    }
    return undefined;
  };

  const hasPending = (): boolean => {
    for (const entry of entries.values()) {
      if (entry.state === 'pending') return true;
    }
    return false;
  };

  const settleWaiters = (): void => {
    const failure = firstFailure();
    if (failure) {
      for (const waiter of waiters) waiter.reject(failure);
      waiters.clear();
      return;
    }

    if (!hasPending()) {
      for (const waiter of waiters) waiter.resolve();
      waiters.clear();
    }
  };

  const release = (id: string): void => {
    const entry = entries.get(id);
    if (!entry || entry.state !== 'pending') return;
    entry.state = 'released';
    settleWaiters();
  };

  const fail = (id: string, reason: unknown): void => {
    const entry = entries.get(id);
    if (!entry || entry.state !== 'pending') return;
    const error =
      reason instanceof ReadinessBarrierError && reason.handleId === id
        ? reason
        : new ReadinessBarrierError(id, entry.label, entry.category, reason);
    entry.state = 'failed';
    entry.error = error;
    settleWaiters();
  };

  const hold = (label: string, category: ReadinessCategory = 'other'): ReadinessHandle => {
    const trimmed = label.trim();
    if (trimmed.length === 0) {
      throw new Error('Readiness barrier label must be a non-empty string');
    }

    const id = `barrier-${++nextId}`;
    entries.set(id, {
      id,
      label: trimmed,
      category,
      state: 'pending',
    });

    return {
      id,
      label: trimmed,
      category,
      release: () => release(id),
      fail: (reason: unknown) => fail(id, reason),
    };
  };

  const snapshot = (predicate?: (entry: ReadinessEntry) => boolean): ReadinessEntry[] => {
    const list: ReadinessEntry[] = [];
    for (const entry of entries.values()) {
      if (!predicate || predicate(entry)) {
        list.push({ ...entry });
      }
    }
    return list;
  };

  const waitUntilReady = (options?: WaitUntilReadyOptions): Promise<void> => {
    if (options?.signal?.aborted) {
      return Promise.reject(
        new ReadinessCancelledError('Readiness wait cancelled', options.signal.reason),
      );
    }

    const failure = firstFailure();
    if (failure) return Promise.reject(failure);
    if (!hasPending()) return Promise.resolve();

    let waiter!: Waiter;
    const waitPromise = new Promise<void>((resolve, reject) => {
      waiter = { resolve, reject };
      waiters.add(waiter);
    });

    return raceWithLifecycle(
      waitPromise,
      options,
      () =>
        snapshot((entry) => entry.state === 'pending').map((entry) => entry.label),
    ).finally(() => {
      waiters.delete(waiter);
    });
  };

  const clearSettled = (): void => {
    for (const [id, entry] of entries.entries()) {
      if (entry.state !== 'pending') {
        entries.delete(id);
      }
    }
  };

  const reset = (): void => {
    entries.clear();
    for (const waiter of waiters) waiter.resolve();
    waiters.clear();
  };

  return {
    hold,
    release,
    fail,
    hasPending,
    getPending: () => snapshot((e) => e.state === 'pending'),
    getFailures: () => snapshot((e) => e.state === 'failed'),
    getEntries: () => snapshot(),
    waitUntilReady,
    clearSettled,
    reset,
  };
}

/** Returns the world's `ReadinessBarrier`, creating and attaching one if absent. */
export function ensureReadinessBarrier(world: World): ReadinessBarrier {
  const existing = world.get(Readiness);
  if (existing) return existing;
  const barrier = createReadinessBarrier();
  world.set(Readiness, barrier);
  return barrier;
}

/** Acquires a labeled readiness hold on `world`. */
export function holdRender(
  world: World,
  label: string,
  category: ReadinessCategory = 'other',
): ReadinessHandle {
  return ensureReadinessBarrier(world).hold(label, category);
}

/**
 * Awaits both legacy `FramePromises` and the world's `Readiness` barrier
 * until all pending work settles, clearing `FramePromises` afterwards.
 */
export async function awaitWorldReadiness(
  world: World,
  options?: WaitUntilReadyOptions,
): Promise<void> {
  const getPendingLabels = (): string[] => {
    const labels = world.get(Readiness)?.getPending().map((e) => e.label) ?? [];
    const pendingPromises = world.get(FramePromises)?.list?.filter((p) => p !== null).length ?? 0;
    if (pendingPromises > 0) {
      labels.push(`frame-promises(${pendingPromises})`);
    }
    return labels;
  };

  const runLoop = async (): Promise<void> => {
    while (true) {
      if (options?.signal?.aborted) {
        throw new ReadinessCancelledError('Readiness wait cancelled', options.signal.reason);
      }

      const promises = world.get(FramePromises)?.list;
      const pendingPromises = promises?.filter((p): p is Promise<unknown> => p !== null) ?? [];
      const barrier = world.get(Readiness);
      const hasFailure = Boolean(barrier?.getFailures().length);
      const hasPendingBarrier = Boolean(barrier?.hasPending());

      if (pendingPromises.length === 0 && !hasPendingBarrier && !hasFailure) {
        return;
      }

      if (pendingPromises.length > 0) {
        await Promise.all(pendingPromises);
        world.set(FramePromises, { list: [] });
      }

      if (barrier && (barrier.hasPending() || barrier.getFailures().length > 0)) {
        await barrier.waitUntilReady({ signal: options?.signal });
      }
    }
  };

  await raceWithLifecycle(runLoop(), options, getPendingLabels);
}
