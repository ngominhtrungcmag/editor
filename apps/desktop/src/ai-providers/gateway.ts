/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The BYOK gateway: the only place a provider key is used. Runs a job on the
// provider with the key the vault holds, keeps the job in memory under a
// `byok:` id, and hands finished files to the project (or the caller) they
// were bound to at submit. Nothing here retries a paid request or falls back
// to Cloud, and nothing logs.

import { randomUUID } from "node:crypto";
import { BYOK_JOB_PREFIX, ByokError, byokCatalog, byokCloudOnlyFlag } from "@diffusionstudio/dapi";
import { ProviderError } from "@diffusionstudio/ai-providers";

import type { DapiErrorCode } from "@diffusionstudio/dapi";
import type { ByokImportRequest, ByokImportedFile, ByokJobView, ByokProvider, ByokTarget } from "@diffusionstudio/dapi";
import type { GeneratedMedia, ProviderAdapter, ProviderJob, ProviderJobRef } from "@diffusionstudio/ai-providers";

export type ByokSource = "desktop" | "local-agent";

export type GatewayDeps = {
  registry: ReadonlyMap<ByokProvider, ProviderAdapter>;
  /** The saved key; null when none, disabled, or (for a local agent) not opted in. */
  credential(provider: ByokProvider, source: ByokSource): Promise<string | null>;
  /** Stores files in the library of `request.projectDir`; rejects `no-project` when another project (or none) is open. */
  importOutputs(request: ByokImportRequest): Promise<ByokImportedFile[]>;
};

export type ByokFile = { filename: string; mediaType: string; bytes: Uint8Array };

/** A job as reported. `files` are a disk target's bytes, held until `delivered`. */
export type ByokResult = { job: ByokJobView; files?: ByokFile[]; saveTo: string | null };

type Entry = {
  id: string;
  provider: ByokProvider;
  model: string;
  ref: ProviderJobRef;
  target: ByokTarget;
  source: ByokSource;
  status: ByokJobView["status"];
  createdAt: number;
  files: ByokFile[] | null;
  assets: ByokJobView["assets"];
  error?: ByokJobView["error"];
  note?: string;
  pendingProject?: string;
  busy?: Promise<ByokResult>;
};

const FILENAME = {
  "audio/wav": "speech.wav",
  "audio/mpeg": "speech.mp3",
  "image/jpeg": "image.jpg",
  "image/png": "image.png",
  "image/webp": "image.webp",
} as const satisfies Record<GeneratedMedia["mediaType"], string>;
const AMBIGUOUS = new Set(["request-failed", "timeout", "aborted"]);
// A job that fails this way will fail again; the others (rate limit, network) are worth another poll.
const FATAL = new Set(["invalid-response", "response-too-large", "invalid-input"]);

// What CLI/MCP callers saw before reasons existed for failures that are not a DapiError: the generic "error".
// shortcut: cast, DapiErrorCode has no generic member; widen it if more callers branch on this.
const GENERIC = "error" as DapiErrorCode;

const notFound = () => new ByokError("not-found", "not-found", "BYOK job not found or expired; BYOK jobs do not survive an app restart.");
const invalidInput = (message: string) => new ByokError("invalid-input", "invalid-input", message);

function providerFailure(error: unknown, submitted = false): ByokError {
  if (!(error instanceof ProviderError)) return new ByokError(GENERIC, "provider-failed", "The provider request failed.");
  const ambiguous = submitted && AMBIGUOUS.has(error.code);
  const message = error.message + (ambiguous ? " The provider may have accepted and billed it; it was not retried." : "");
  if (error.code === "unavailable") return new ByokError("unsupported", "unsupported", message);
  if (error.code === "invalid-input") return new ByokError("invalid-input", "invalid-input", message);
  if (error.code === "missing-credential") return new ByokError("invalid-input", "no-credential", message);
  if (error.code === "invalid-credential") return new ByokError("invalid-input", "invalid-credential", message);
  if (error.code === "rate-limited") return new ByokError(GENERIC, "rate-limited", message);
  return new ByokError(GENERIC, ambiguous ? "submit-unknown" : "provider-failed", message);
}

export class ByokGateway {
  private readonly deps: GatewayDeps;
  // shortcut: jobs live until the app quits, so a long session keeps their (small) records; add expiry with durable jobs.
  private readonly jobs = new Map<string, Entry>();

  constructor(deps: GatewayDeps) {
    this.deps = deps;
  }

  /** `args` is the generate request; `target` is asked for only once the key is known to be usable. */
  async submit(request: {
    provider: ByokProvider;
    args: Record<string, unknown>;
    source: ByokSource;
    target: () => Promise<ByokTarget>;
  }): Promise<ByokResult> {
    const { provider, args, source } = request;
    const flag = byokCloudOnlyFlag(args);
    if (flag) throw invalidInput(`\`${flag}\` is a Cloud option: BYOK jobs have no credits to estimate or cap.`);
    const { displayName, model } = byokCatalog[provider];
    if (args.model !== model.id) throw invalidInput(`${displayName} runs ${model.id}, not ${String(args.model)}.`);
    const input: Record<string, unknown> = { model: model.id };
    for (const field of Object.keys(model.input)) if (args[field] !== undefined) input[field] = args[field];

    const key = await this.key(provider, source);
    const target = await request.target();
    let submitted: ProviderJob;
    try {
      // No abort signal: a caller that goes away must not leave a paid request half-sent.
      submitted = await this.adapter(provider).submit(input, { credential: { provider, key } });
    } catch (error) {
      throw providerFailure(error, true);
    }
    const entry: Entry = {
      id: BYOK_JOB_PREFIX + randomUUID(),
      provider,
      model: model.id,
      ref: submitted,
      target,
      source,
      status: "queued",
      createdAt: Date.now(),
      files: null,
      assets: [],
    };
    this.jobs.set(entry.id, entry);
    this.apply(entry, submitted);
    // The job id must reach the caller even if the import fails: the next poll retries it.
    return this.settle(entry).catch(() => this.result(entry));
  }

  /** A job is visible only to the kind of caller that started it: agents never drive the desktop's jobs, nor the reverse. */
  async job(id: string, source: ByokSource, options: { cancel?: boolean } = {}): Promise<ByokResult> {
    const entry = this.jobs.get(id);
    if (!entry || entry.source !== source) throw notFound();
    // Concurrent polls share one run: one download, one import.
    if (options.cancel) await entry.busy?.catch(() => undefined);
    const run = (entry.busy ??= this.advance(entry, options.cancel === true).finally(() => {
      entry.busy = undefined;
    }));
    return run;
  }

  /** This source's jobs, newest first, as views (never bytes). */
  list(source: ByokSource): ByokJobView[] {
    return [...this.jobs.values()]
      .filter((entry) => entry.source === source)
      .map((entry) => this.result(entry).job)
      .reverse(); // Map keeps insertion order, so reversed is newest first even within one millisecond.
  }

  /** The caller wrote a disk job's files: keep where, and drop the bytes. */
  delivered(id: string, assets: ByokJobView["assets"]): void {
    const entry = this.jobs.get(id);
    if (!entry) return;
    entry.assets = assets;
    entry.files = null;
  }

  async validateCredential(provider: ByokProvider): Promise<"valid" | "invalid" | "unavailable"> {
    const key = await this.key(provider, "desktop");
    try {
      return await this.adapter(provider).validateCredential({ credential: { provider, key } });
    } catch (error) {
      throw providerFailure(error);
    }
  }

  private adapter(provider: ByokProvider): ProviderAdapter {
    const adapter = this.deps.registry.get(provider);
    if (!adapter) throw new Error(`No adapter for ${provider}.`);
    return adapter;
  }

  private async key(provider: ByokProvider, source: ByokSource): Promise<string> {
    const key = await this.deps.credential(provider, source);
    if (key) return key;
    const name = byokCatalog[provider].displayName;
    // The vault's null hides why; for an agent, a desktop key that exists means access is what is off. The key is never read out.
    if (source === "local-agent" && (await this.deps.credential(provider, "desktop"))) {
      throw new ByokError("invalid-input", "agent-access-off", `${name} has no usable key for agents: allow agent access for it in Settings → AI Providers.`);
    }
    throw new ByokError("invalid-input", "no-credential", `${name} has no usable key: save and enable one in Settings → AI Providers${source === "local-agent" ? ", and allow agent access for it" : ""}.`);
  }

  private async advance(entry: Entry, cancel: boolean): Promise<ByokResult> {
    if (entry.files || entry.status === "succeeded") return this.settle(entry);
    if (entry.status === "failed" || entry.status === "canceled") return this.result(entry);

    const options = { credential: { provider: entry.provider, key: await this.key(entry.provider, entry.source) } };
    const adapter = this.adapter(entry.provider);
    try {
      if (cancel) {
        const outcome = await adapter.cancel(entry.ref, options);
        if (outcome === "cancelled") {
          entry.status = "canceled";
          return this.result(entry);
        }
        if (outcome === "cancellation-requested") {
          entry.note = "Cancellation was requested; the provider has not confirmed that the job stopped.";
          return this.result(entry);
        }
        if (outcome === "unavailable") throw new ProviderError("unavailable");
      }
      this.apply(entry, await adapter.poll(entry.ref, options));
    } catch (error) {
      if (error instanceof ProviderError && FATAL.has(error.code)) {
        entry.status = "failed";
        entry.error = { code: error.code === "invalid-input" ? "invalid-input" : "provider-failed", message: error.message };
        return this.result(entry);
      }
      throw providerFailure(error);
    }
    return this.settle(entry);
  }

  private apply(entry: Entry, job: ProviderJob): void {
    entry.ref = job;
    entry.status = job.status === "completed" ? "succeeded" : job.status;
    if (job.status !== "completed") return;
    entry.files = job.outputs.map(({ mediaType, bytes }) => ({
      filename: FILENAME[mediaType],
      mediaType,
      bytes,
    }));
  }

  // Hands a finished job's files over. A library job whose project is not the
  // open one keeps them, and tries again on the next poll.
  private async settle(entry: Entry): Promise<ByokResult> {
    const { target, files } = entry;
    if (target.kind === "library" && files) {
      try {
        const imported = await this.deps.importOutputs({
          jobId: entry.id,
          projectDir: target.projectDir,
          path: target.path,
          provider: entry.provider,
          model: entry.model,
          files,
        });
        entry.assets = imported;
        entry.files = null;
        entry.pendingProject = undefined;
      } catch (error) {
        if (!(error instanceof Error && (error as { code?: unknown }).code === "no-project")) throw error;
        entry.pendingProject = target.projectDir;
      }
    }
    return this.result(entry);
  }

  private result(entry: Entry): ByokResult {
    const job: ByokJobView = {
      id: entry.id,
      provider: entry.provider,
      model: entry.model,
      status: entry.status,
      ...(entry.target.kind === "library" ? { projectDir: entry.target.projectDir } : {}),
      createdAt: entry.createdAt,
      cost: "unavailable",
      assets: entry.assets.map((asset) => ({ ...asset })),
      ...(entry.pendingProject === undefined ? {} : { pendingProject: entry.pendingProject }),
      ...(entry.error ? { error: entry.error } : {}),
      ...(entry.note ? { note: entry.note } : {}),
    };
    const disk = entry.target.kind === "disk";
    return {
      job,
      saveTo: disk ? entry.target.path : null,
      ...(disk && entry.files ? { files: entry.files } : {}),
    };
  }
}
