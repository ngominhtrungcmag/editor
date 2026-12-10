/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BYOK from the renderer: the desktop's saved provider keys (never the keys
 * themselves) and a job run through main, which holds the key and imports the
 * files. There is no Cloud fallback: a failure here is a failure.
 */

import { MAIN_CHANNELS } from "@desktop/main-channels";
import { BYOK_PROVIDER_IDS, byokCatalog } from "@diffusionstudio/dapi";

import { mainBridge } from "./ipc";

import type { ByokJobView, ByokProvider } from "@diffusionstudio/dapi";

/** How often a running job is asked for its state. */
const POLL_INTERVAL = 1500;

/** How many polls in a row may fail before the job is given up on (it stays in main). */
const MAX_FAILURES = 5;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The providers whose key is saved and enabled; none outside the desktop app. */
export async function enabledByokProviders(): Promise<ByokProvider[]> {
  if (!window.desktop) return [];
  const status = await mainBridge.call(MAIN_CHANNELS.CREDENTIALS_STATUS, undefined);
  return BYOK_PROVIDER_IDS.filter((id) => status.providers.some((p) => p.provider === id && p.enabled));
}

export const byokModel = (provider: ByokProvider) => byokCatalog[provider].model;

/**
 * Submits once (a paid submit is never retried) and polls to the end. Resolves
 * with the job as it ended (or as it was when `alive` turned false); when `signal` aborts the job is asked to cancel
 * and followed to its end, so what was already paid for is not lost.
 */
export async function runByok(
  provider: ByokProvider,
  input: Record<string, unknown>,
  projectDir: string,
  onUpdate: (job: ByokJobView) => void,
  signal: AbortSignal,
  alive: () => boolean,
): Promise<ByokJobView> {
  let job = await mainBridge.call(MAIN_CHANNELS.BYOK_GENERATE, {
    provider,
    input,
    target: { kind: "library", projectDir, path: null },
  });
  onUpdate(job);

  let canceled = false;
  let failures = 0;
  // Polling stops with the editor; main keeps the job.
  while ((job.status === "queued" || job.status === "running") && alive()) {
    await sleep(POLL_INTERVAL);
    const cancel: boolean = signal.aborted && !canceled;
    canceled ||= cancel;
    try {
      job = await mainBridge.call(MAIN_CHANNELS.BYOK_JOB, { id: job.id, ...(cancel && { cancel: true }) });
      failures = 0;
      onUpdate(job);
    } catch (error) {
      if (++failures >= MAX_FAILURES) throw error;
    }
  }
  return job;
}
