/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export class ReadinessTimeoutError extends Error {
  readonly timeoutMs: number;
  readonly pendingLabels: string[];

  constructor(timeoutMs: number, pendingLabels: string[]) {
    const labelsText = pendingLabels.length > 0 ? pendingLabels.join(', ') : 'none';
    super(`Readiness timed out after ${timeoutMs}ms (pending: ${labelsText})`);
    this.name = 'ReadinessTimeoutError';
    this.timeoutMs = timeoutMs;
    this.pendingLabels = [...pendingLabels];
  }
}

export class ReadinessCancelledError extends Error {
  readonly status = 'cancelled' as const;

  constructor(message = 'Readiness wait cancelled', cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'ReadinessCancelledError';
  }
}

export function isReadinessCancelledError(error: unknown): error is ReadinessCancelledError {
  if (error instanceof ReadinessCancelledError) return true;
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { name?: unknown; status?: unknown };
  return candidate.name === 'ReadinessCancelledError' && candidate.status === 'cancelled';
}

export type WaitUntilReadyOptions = {
  timeoutMs?: number;
  signal?: AbortSignal;
};

/** Races `promise` against optional timeout and `AbortSignal`, cleaning up listeners/timers. */
export async function raceWithLifecycle<T>(
  promise: Promise<T>,
  options: WaitUntilReadyOptions | undefined,
  getPendingLabels: () => string[],
): Promise<T> {
  const timeoutMs = options?.timeoutMs;
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    throw new RangeError(`timeoutMs must be a positive finite number, got ${String(timeoutMs)}`);
  }

  const signal = options?.signal;
  if (signal?.aborted) {
    throw new ReadinessCancelledError('Readiness wait cancelled', signal.reason);
  }

  if (timeoutMs === undefined && !signal) {
    return promise;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const lifecyclePromise = new Promise<never>((_, reject) => {
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        reject(new ReadinessTimeoutError(timeoutMs, getPendingLabels()));
      }, timeoutMs);
    }

    if (signal) {
      onAbort = () => {
        reject(new ReadinessCancelledError('Readiness wait cancelled', signal.reason));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });

  try {
    return await Promise.race([promise, lifecyclePromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

export type RetryOptions = {
  maxRetries: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  signal?: AbortSignal;
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  onRetry?: (error: unknown, attempt: number) => void;
};

function sleepWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new ReadinessCancelledError('Retry cancelled', signal.reason));
  }
  if (delayMs <= 0) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    };

    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);

    if (signal) {
      onAbort = () => {
        cleanup();
        reject(new ReadinessCancelledError('Retry cancelled', signal.reason));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** Retries `operation` with bounded exponential backoff, respecting `AbortSignal`. */
export async function retryWithBackoff<T>(
  operation: (attempt: number, signal?: AbortSignal) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const { maxRetries, baseDelayMs = 25, maxDelayMs = 1000, signal, shouldRetry, onRetry } = options;
  if (!Number.isFinite(maxRetries) || !Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new RangeError(`maxRetries must be a non-negative integer, got ${String(maxRetries)}`);
  }

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      throw new ReadinessCancelledError('Retry cancelled', signal.reason);
    }

    try {
      return await operation(attempt, signal);
    } catch (error) {
      if (isReadinessCancelledError(error)) throw error;
      if (attempt >= maxRetries) throw error;
      if (shouldRetry && !shouldRetry(error, attempt)) throw error;

      onRetry?.(error, attempt);
      const delayMs = Math.min(maxDelayMs, Math.max(0, baseDelayMs) * 2 ** attempt);
      await sleepWithAbort(delayMs, signal);
    }
  }

  throw new Error('retryWithBackoff exited unexpectedly');
}
