/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ProviderError } from "./errors.js";
import type { FetchLike } from "./types.js";

function retryDelay(header: string | null, attempt: number) {
  const backoff = 250 * 2 ** attempt;
  if (!header) return backoff;
  const wait = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Math.max(backoff, wait || 0);
}

export function createHttp(fetcher: FetchLike, timeoutMs: number) {
  return async function request<T>(
    url: string,
    init: RequestInit,
    consume: (response: Response, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const timeout = new AbortController();
    const signal = init.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal;
    const abortError = () => new ProviderError(init.signal?.aborted ? "aborted" : "timeout");
    if (signal.aborted) throw abortError();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    let onAbort: () => void = () => {};
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(abortError());
      signal.addEventListener("abort", onAbort, { once: true });
    });
    let backoff: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + timeoutMs;
    // Only read requests may be replayed. All attempts share the original deadline.
    const retries = (init.method ?? "GET") === "GET" ? 2 : 0;
    try {
      for (let attempt = 0; ; attempt++) {
        if (signal.aborted) throw abortError();
        let response: Response | undefined;
        let wait: number;
        try {
          response = await Promise.race([
            aborted,
            fetcher(url, { ...init, signal, redirect: "error", credentials: "omit" }),
          ]);
          if (signal.aborted) throw abortError();
          if (response.redirected || (response.status >= 300 && response.status < 400)) {
            throw new ProviderError("request-failed", response.status);
          }
          return await Promise.race([aborted, consume(response, signal)]);
        } catch (error) {
          const transient = !response || response.status === 429 || response.status === 503
            || (response.ok && error instanceof TypeError);
          if (signal.aborted || attempt >= retries || !transient) throw error;
          wait = retryDelay(response?.headers.get("retry-after") ?? null, attempt);
          if (Date.now() + wait >= deadline) throw error;
        } finally {
          if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
        }
        await Promise.race([
          aborted,
          new Promise<void>((resolve) => { backoff = setTimeout(resolve, wait); }),
        ]);
      }
    } catch (error) {
      if (signal.aborted) throw abortError();
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("request-failed");
    } finally {
      clearTimeout(backoff);
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  };
}

export type HttpRequest = ReturnType<typeof createHttp>;

export function requireSuccess(response: Response): void {
  if (response.ok) return;
  const { status } = response;
  if (status === 401 || status === 403) throw new ProviderError("invalid-credential", status);
  if (status === 429) throw new ProviderError("rate-limited", status);
  throw new ProviderError("request-failed", status);
}

export async function readBytes(
  response: Response,
  signal: AbortSignal,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(response.headers.get("content-length")) > limit) throw new ProviderError("response-too-large");
  if (!response.body) throw new ProviderError("invalid-response");
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    let bytes = new Uint8Array(0);
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const nextLength = length + value.byteLength;
      if (nextLength > limit) throw new ProviderError("response-too-large");
      if (nextLength > bytes.byteLength) {
        const next = new Uint8Array(Math.min(limit, Math.max(nextLength, bytes.byteLength * 2)));
        next.set(bytes.subarray(0, length));
        bytes = next;
      }
      bytes.set(value, length);
      length = nextLength;
    }
    if (signal.aborted) throw new ProviderError("aborted");
    if (!length) throw new ProviderError("invalid-response");
    return bytes.subarray(0, length);
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export async function readJson(
  response: Response,
  signal: AbortSignal,
  limit = 1024 * 1024,
): Promise<unknown> {
  const bytes = await readBytes(response, signal, limit);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new ProviderError("invalid-response");
  }
}
