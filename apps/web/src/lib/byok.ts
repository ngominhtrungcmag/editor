/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BYOK from the renderer: the desktop's saved provider keys (never the keys
 * themselves) and a job run through main, which holds the key and imports the
 * files. There is no Cloud fallback: a failure here is a failure.
 */

import { createEffect, createRoot, createSignal, on } from "solid-js";
import { toast } from "somoto";
import { MAIN_CHANNELS } from "@desktop/main-channels";
import { BYOK_PROVIDER_IDS, byokCatalog } from "@diffusionstudio/dapi";

import { appleCan, encodeAppleMedia, refreshAppleAi } from "./apple-ai";
import { byokOnly } from "./byok-mode";
import { mainBridge } from "./ipc";
import { isTauriDesktop } from "./tauri-desktop";

import type { ByokErrorReason, ByokImage, ByokJobView, ByokProvider } from "@diffusionstudio/dapi";

/** How often a running job is asked for its state. */
const POLL_INTERVAL = 1500;

/** How many polls in a row may fail before the job is given up on (it stays in main). */
const MAX_FAILURES = 5;

const LIST_MAX_ATTEMPTS = 5;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The providers whose key is saved and enabled; none outside the desktop app. */
export async function enabledByokProviders(): Promise<ByokProvider[]> {
  if (!window.desktop) return [];
  const status = await mainBridge.call(MAIN_CHANNELS.CREDENTIALS_STATUS, undefined);
  const tauri = isTauriDesktop();
  if (tauri && status.providers.some((entry) => entry.provider === "apple" && entry.enabled)) await refreshAppleAi();
  return BYOK_PROVIDER_IDS.filter((id) => (!tauri || id !== "apple" || appleCan("speech")) &&
    status.providers.some((p) => p.provider === id && p.enabled));
}

const [enabled, setEnabled] = createSignal<ByokProvider[]>([]);
/** The enabled providers as last read, for what must be known synchronously (command availability). */
export const byokEnabled = enabled;
export const refreshByokEnabled = async () => setEnabled(await enabledByokProviders().catch(() => []));
/** Refreshes on mount and when BYOK is selected, for the lifetime of the caller. */
export function watchByokEnabled(): void {
  createEffect(on(byokOnly, (on) => void (on && refreshByokEnabled())));
}

// Tauri only watches from the editor. Dashboard provider settings refresh on explicit access.
if (!isTauriDesktop()) createRoot(watchByokEnabled);

export const byokModel = (provider: ByokProvider) => byokCatalog[provider].models[0];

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
  signal.throwIfAborted();
  if (isTauriDesktop() && Array.isArray(input.images)) {
    const images = input.images as ByokImage[];
    if (images.reduce((total, image) => total + image.bytes.length, 0) > 50 * 1024 * 1024) {
      throw new Error("The reference images exceed the desktop transfer limit.");
    }
    input = { ...input, images: images.map(({ bytes, ...image }) => ({ ...image, base64: encodeAppleMedia(bytes) })) };
  }
  let job = await mainBridge.call(MAIN_CHANNELS.BYOK_GENERATE, {
    provider,
    input,
    target: { kind: "library", projectDir, path: null },
  });
  onUpdate(job);

  let canceled = false;
  let failures = 0;
  let cancelRequest: Promise<ByokJobView | undefined> | undefined;
  const cancel = () => {
    if (!cancelRequest && !canceled && alive() && (job.status === "queued" || job.status === "running")) {
      cancelRequest = mainBridge.call(MAIN_CHANNELS.BYOK_JOB, { id: job.id, cancel: true })
        .then((result) => {
          canceled = true;
          return result;
        }, () => undefined);
    }
  };
  signal.addEventListener("abort", cancel);
  try {
    while ((job.status === "queued" || job.status === "running") && alive()) {
      if (signal.aborted) cancel();
      if (cancelRequest) {
        const result = await cancelRequest;
        cancelRequest = undefined;
        if (result) {
          job = result;
          failures = 0;
          onUpdate(job);
          continue;
        }
        if (++failures >= MAX_FAILURES) throw new Error("Could not confirm cancellation. Check the provider dashboard.");
      }
      await sleep(POLL_INTERVAL);
      if (!alive()) break;
      if (signal.aborted && !canceled) {
        cancel();
        continue;
      }
      try {
        const polled = await mainBridge.call(MAIN_CHANNELS.BYOK_JOB, { id: job.id });
        if (!cancelRequest) {
          job = polled;
          failures = 0;
          onUpdate(job);
        }
      } catch (error) {
        if (!cancelRequest && ++failures >= MAX_FAILURES) throw error;
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
  }
  return job;
}

/** The last folder name of a project dir, for "Saves to ..." and notices. */
export const folderName = (dir: string) => dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;

/** The code a bridge rejection carries (a ByokErrorReason or DapiError code), read defensively. */
export function byokErrorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

export type ByokErrorAction = "open-settings" | "retry-later" | "check-provider-dashboard";

/** Plain copy and the one action that helps, per reason; the provider's own text is never shown for a key problem. */
export function describeByokError(
  reasonOrCode: string | undefined,
  message: string,
  provider?: ByokProvider,
): { text: string; action?: ByokErrorAction } {
  const name = provider ? byokCatalog[provider].displayName : "the provider";
  switch (reasonOrCode as ByokErrorReason | undefined) {
    case "no-credential":
      return { text: `No ${name} key is saved or enabled on this device. Add one in Settings, AI Providers.`, action: "open-settings" };
    case "invalid-credential":
      return { text: `${name} rejected the saved key. Replace it in Settings, AI Providers.`, action: "open-settings" };
    case "rate-limited":
      return { text: `${name} is limiting requests right now. Nothing was generated. Wait a little and try again.`, action: "retry-later" };
    case "provider-failed":
      return { text: `${name} could not complete the request. Try again later.${message ? ` (${message})` : ""}`, action: "retry-later" };
    case "submit-unknown":
      return {
        text: `The connection to ${name} was lost while sending the request. ${name} may have accepted and billed it. It was not retried. Check the ${name} dashboard before trying again.`,
        action: "check-provider-dashboard",
      };
    case "agent-access-off":
      return { text: "Agent access is off for this provider. It only affects CLI and MCP agents, not the editor." };
    case "not-found":
      return { text: "This job is no longer known to the app, for example after a restart. Check the project library for its files." };
    case "unsupported":
      return { text: `This isn't supported: ${message}` };
    case "invalid-input":
      return { text: `The request was not valid: ${message}` };
    default:
      return { text: message || "The generation failed." };
  }
}

type Call = (channel: string, payload?: unknown) => Promise<unknown>;

export type RecoverDeps = {
  call: Call;
  sleep: (ms: number) => Promise<void>;
  alive: () => boolean;
  warnAmbiguous: (count: number) => void;
};

const defaultDeps: RecoverDeps = {
  call: (channel, payload) => (mainBridge.call as Call)(channel, payload),
  sleep,
  alive: () => true,
  warnAmbiguous: (count) => {
    if (isTauriDesktop()) {
      toast("Paid job status unknown", {
        description: `${count} paid job(s) may have been accepted. Check the provider dashboard before submitting again.`,
      });
    }
  },
};

function warnManualRecovery(): void {
  toast.error("Paid result needs manual recovery", {
    description: "Recover the result from the provider dashboard before submitting again.",
  });
}

async function listJobsForRecovery(deps: RecoverDeps): Promise<ByokJobView[]> {
  const tauri = isTauriDesktop();
  for (let attempt = 1; !tauri || deps.alive(); attempt++) {
    try {
      const jobs = (await deps.call(MAIN_CHANNELS.BYOK_JOBS, undefined)) as ByokJobView[];
      return tauri && !deps.alive() ? [] : jobs;
    } catch (error) {
      if (!tauri || byokErrorCode(error) !== "byok-host-busy") throw error;
      if (!deps.alive()) break;
      if (attempt === LIST_MAX_ATTEMPTS) {
        toast.error("Could not check for paid results", {
          description: "The BYOK host is busy. Reopen this project to check again or review your jobs in the provider dashboard.",
        });
        break;
      }
      await deps.sleep(POLL_INTERVAL);
    }
  }
  return [];
}

/**
 * Brings jobs for the open project into it: files waiting for
 * the project are imported, retrying if the Tauri host is busy. Queued/running jobs are polled
 * to their end. Jobs of other projects are never touched. Results go to the
 * library; a failing poll gives that job up (it stays in main), never the rest.
 */
export async function recoverByokJobs(
  projectDir: string,
  overrides: Partial<RecoverDeps> = {},
): Promise<{ imported: ByokJobView[]; resumed: ByokJobView[] }> {
  const deps = { ...defaultDeps, ...overrides };
  const jobs = await listJobsForRecovery(deps);
  const mine = jobs.filter((job) => job.projectDir === projectDir);
  const ambiguous = mine.filter((job) => job.error?.code === "submit-unknown").length;
  if (ambiguous && deps.alive()) deps.warnAmbiguous(ambiguous);
  const settle = async (job: ByokJobView, poll: boolean): Promise<ByokJobView | undefined> => {
    let failures = 0;
    let current = job;
    try {
      do {
        if (poll || failures > 0) await deps.sleep(POLL_INTERVAL);
        if (!deps.alive()) return undefined;
        try {
          current = (await deps.call(MAIN_CHANNELS.BYOK_JOB, { id: job.id })) as ByokJobView;
          failures = 0;
        } catch (error) {
          const code = byokErrorCode(error);
          if (code === "manual-recovery") {
            if (deps.alive()) warnManualRecovery();
            return undefined;
          }
          if (!poll && (code !== "byok-host-busy" || !isTauriDesktop())) return undefined;
          if (++failures >= MAX_FAILURES) return undefined;
        }
      } while (deps.alive() && (failures > 0 || (poll && (current.status === "queued" || current.status === "running"))));
    } catch {
      return undefined;
    }
    return current;
  };
  const recoverable = mine.filter((job) => {
    if (job.error?.code !== "manual-recovery") return true;
    if (deps.alive()) warnManualRecovery();
    return false;
  });
  const imported: ByokJobView[] = [];
  for (const job of recoverable.filter((job) => job.pendingProject)) {
    const result = await settle(job, false);
    if (result && !result.pendingProject) imported.push(result);
  }
  const resumed = await Promise.all(recoverable
    .filter((job) => !job.pendingProject && (job.status === "queued" || job.status === "running"))
    .map((job) => settle(job, true)));
  return {
    imported,
    resumed: resumed.filter((job): job is ByokJobView => !!job),
  };
}

/** One line for the notice, or undefined when there was nothing to recover. */
export function recoverySummary(result: { imported: ByokJobView[]; resumed: ByokJobView[] }): string | undefined {
  const files = (jobs: ByokJobView[]) => jobs.reduce((n, job) => n + job.assets.length, 0);
  const parts = [];
  if (result.imported.length) parts.push(`Imported ${files(result.imported)} file(s) from ${result.imported.length} BYOK job(s)`);
  const done = result.resumed.filter((job) => job.status === "succeeded");
  if (result.resumed.length) parts.push(`Resumed ${result.resumed.length} job(s): ${done.length} finished`);
  return parts.length ? `${parts.join(". ")}. Results are in the library.` : undefined;
}
