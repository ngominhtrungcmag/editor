/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { AssetManifest, CompositionDefinition } from '@orbital/runtime';
import type { EncoderProgress } from './types';

export const RENDER_MANIFEST_VERSION = 1 as const;

export type RenderStatus = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';

export type RenderManifestOutput = {
  format: string;
  codec: string | null;
  width: number;
  height: number;
  fps: number;
  framesRendered: number;
  status: RenderStatus;
  path?: string | null;
  sizeBytes?: number | null;
};

export type RenderManifestError = {
  code: string;
  message: string;
  details?: unknown;
};

export type RenderManifest = {
  version: typeof RENDER_MANIFEST_VERSION;
  composition: CompositionDefinition;
  props: unknown;
  assets: AssetManifest;
  output: RenderManifestOutput;
  errors: RenderManifestError[];
};

/** Builds an `EncoderProgress` payload with total, completed, percentage, status, and ETA. */
export function createProgressEvent(
  completed: number,
  total: number,
  status: RenderStatus,
  startTimeMs?: number,
): EncoderProgress {
  const safeTotal = Math.max(0, total);
  const safeCompleted = Math.max(0, Math.min(safeTotal, completed));
  const percentage =
    safeTotal === 0
      ? status === 'completed'
        ? 100
        : 0
      : Math.round((safeCompleted / safeTotal) * 10000) / 100;

  let remainingMs = 0;
  if (startTimeMs !== undefined && safeCompleted > 0 && safeTotal > safeCompleted) {
    const elapsedMs = Math.max(0, performance.now() - startTimeMs);
    remainingMs = (elapsedMs / safeCompleted) * (safeTotal - safeCompleted);
  }

  return {
    total: safeTotal,
    progress: safeCompleted,
    completed: safeCompleted,
    percentage,
    status,
    remaining: new Date(remainingMs),
  };
}

/**
 * Lossless FIFO progress queue: slow async consumers never drop or reorder
 * progress events, and `flush()` awaits full delivery of all queued events.
 */
export function createProgressQueue<T>(
  consumer?: (event: T) => void | Promise<void>,
): {
  push(event: T): void;
  flush(): Promise<void>;
  pendingCount(): number;
} {
  const queue: T[] = [];
  let inFlight = false;
  let drainPromise: Promise<void> | null = null;

  const drain = async (): Promise<void> => {
    inFlight = true;
    try {
      while (queue.length > 0) {
        const next = queue.shift()!;
        if (consumer) {
          await consumer(next);
        }
      }
    } finally {
      inFlight = false;
      drainPromise = null;
    }
  };

  const push = (event: T): void => {
    queue.push(event);
    if (!drainPromise) {
      drainPromise = drain();
    }
  };

  const flush = async (): Promise<void> => {
    while (drainPromise) {
      await drainPromise;
    }
  };

  const pendingCount = (): number => queue.length + (inFlight ? 1 : 0);

  return { push, flush, pendingCount };
}

/** Builds a versioned `RenderManifest` recording composition, props, assets, output, and errors. */
export function createRenderManifest(params: {
  composition: CompositionDefinition;
  output: RenderManifestOutput;
  errors?: RenderManifestError[];
}): RenderManifest {
  return {
    version: RENDER_MANIFEST_VERSION,
    composition: params.composition,
    props: params.composition.inputProps,
    assets: params.composition.assets,
    output: { ...params.output },
    errors: params.errors ? [...params.errors] : [],
  };
}
