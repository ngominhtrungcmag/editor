/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The BYOK gateway: the only place a provider key is used. Runs a job on the
// provider with the key the vault holds and hands finished files to the
// destination bound at submit. fal library jobs are checkpointed for restart.

import { randomUUID } from "node:crypto";
import { BYOK_JOB_PREFIX, ByokError, DapiError, byokCatalog, byokCloudOnlyFlag, byokDefaultModel, byokFindModel } from "@orbital/dapi";
import { ProviderError } from "@orbital/ai-providers";
import type { FalRecovery, RecoveryRecord } from "./fal-recovery";

import type { DapiErrorCode } from "@orbital/dapi";
import type { ByokImage, ByokImportRequest, ByokImportedFile, ByokInput, ByokJobView, ByokProvider, ByokTarget } from "@orbital/dapi";
import type { GeneratedMedia, ProviderAdapter, ProviderJob, ProviderJobRef } from "@orbital/ai-providers";

export type ByokSource = "desktop" | "local-agent";

export type GatewayDeps = {
  registry: ReadonlyMap<ByokProvider, ProviderAdapter>;
  /** The saved key; null when none, disabled, or (for a local agent) not opted in. A keyless provider answers "" when enabled. */
  credential(provider: ByokProvider, source: ByokSource): Promise<string | null>;
  /** Stores files in the library of `request.projectDir`; rejects `no-project` when another project (or none) is open. */
  importOutputs(request: ByokImportRequest): Promise<ByokImportedFile[]>;
  recovery?: Pick<FalRecovery, "load" | "expired" | "reserve" | "write" | "remove"> & {
    supports?(provider: ByokProvider): boolean;
    complete?(record: RecoveryRecord, job: ByokJobView): Promise<void>;
  };
  projectId?(dir: string): Promise<string | undefined>;
};

/** What a model's `images` field allows, from the catalog. */
export type ImageSpec = { min: number; max: number; maxBytes: number; maxTotalBytes: number; mediaTypes: readonly string[] };

export type ByokFile = { filename: string; mediaType: string; bytes: Uint8Array };

/** A job as reported. `files` are a disk target's bytes, held until `delivered`. */
export type ByokResult = { job: ByokJobView; files?: ByokFile[]; saveTo: string | null };

type Entry = {
  id: string;
  provider: ByokProvider;
  model: string;
  input: ByokInput;
  ref: ProviderJobRef | null;
  recovery?: RecoveryRecord;
  checkpointed?: boolean;
  checkpointWrite?: Promise<void>;
  target: ByokTarget;
  source: ByokSource;
  status: ByokJobView["status"];
  createdAt: number;
  files: ByokFile[] | null;
  assets: ByokJobView["assets"];
  error?: ByokJobView["error"];
  note?: string;
  pendingProject?: string;
  polling?: AbortController;
  busy?: Promise<ByokResult>;
};

const EXTENSION = {
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
} as const satisfies Record<GeneratedMedia["mediaType"], string>;
// The file's name stem, by what the model makes.
const STEM = { "text-to-speech": "speech", "text-to-music": "music", "text-to-sfx": "sound-effect", "text-to-video": "video" } as Record<string, string>;
// The request as a job reports it (for rerun and reuse): no image bytes, only library paths, and only when every image has one.
function inputRecord(input: Record<string, unknown>): ByokInput {
  const { images, ...rest } = input;
  const sources = Array.isArray(images)
    ? images.map((image) => (image as ByokImage).src).filter((src): src is string => typeof src === "string" && src.length > 0 && src.length <= 512 && !src.includes("\0") && !src.startsWith("/"))
    : [];
  return { ...(rest as ByokInput), ...(Array.isArray(images) && sources.length === images.length ? { images: sources } : {}) };
}
const AMBIGUOUS = new Set(["request-failed", "timeout", "aborted"]);
// A job that fails this way will fail again; the others (rate limit, network) are worth another poll.
const FATAL = new Set(["invalid-response", "response-too-large", "invalid-input", "job-failed"]);

// What CLI/MCP callers saw before reasons existed for failures that are not a DapiError: the generic "error".
// shortcut: cast, DapiErrorCode has no generic member; widen it if more callers branch on this.
const GENERIC = "error" as DapiErrorCode;

const notFound = () => new ByokError("not-found", "not-found", "BYOK job not found or expired; some jobs expire on app restart.");
const invalidInput = (message: string) => new ByokError("invalid-input", "invalid-input", message);

function providerFailure(error: unknown, submitted?: ByokProvider): ByokError {
  if (!(error instanceof ProviderError)) return new ByokError(GENERIC, "provider-failed", "The provider request failed.");
  const ambiguous = submitted !== undefined && (
    AMBIGUOUS.has(error.code) || (submitted !== "apple" && (error.code === "invalid-response" || error.code === "response-too-large"))
  );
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
  private readonly jobs = new Map<string, Entry>();
  private recoveryTimer?: ReturnType<typeof setInterval>;

  private readonly events: { source: ByokSource; line: string }[] = [];

  diagnostics(source: ByokSource): string[] {
    return this.events.filter((event) => event.source === source).map((event) => event.line);
  }

  private async measure<T extends ProviderJob | string>(
    source: ByokSource, provider: ByokProvider, model: string | null,
    operation: "submit" | "poll" | "cancel" | "validate", call: () => Promise<T>,
  ): Promise<T> {
    const start = performance.now();
    let status = "failed";
    let httpStatus: number | undefined;
    try {
      const result = await call();
      status = typeof result === "string" ? result : result.status;
      return result;
    } catch (error) {
      if (error instanceof ProviderError) {
        status = error.code;
        httpStatus = error.status;
      }
      throw error;
    } finally {
      const latencyMs = Math.round(performance.now() - start);
      const line = JSON.stringify({ provider, model, operation, status, httpStatus, latencyMs });
      this.events.push({ source, line });
      if (this.events.length > 100) this.events.shift();
    }
  }

  constructor(deps: GatewayDeps) {
    this.deps = deps;
  }

  async restore(): Promise<void> {
    for (const record of await this.deps.recovery?.load() ?? []) {
      const { id, ref, model, target, source, createdAt, files } = record;
      const provider = record.provider ?? "fal";
      const name = byokCatalog[provider].displayName;
      this.jobs.set(id, {
        id, ref, model, target, source, createdAt, files, provider, recovery: record, checkpointed: true,
        input: { model }, assets: [], status: files ? "succeeded" : ref ? "queued" : "failed",
        pendingProject: files ? target.projectDir : undefined,
        error: ref ? undefined : { code: "submit-unknown", message: `${name} may have accepted and billed the request. Check the provider dashboard before trying again.` },
        ...record.terminal,
      });
    }
  }

  async flushCheckpoints(): Promise<boolean> {
    let durable = true;
    for (const entry of this.jobs.values()) {
      if (entry.recovery?.ref && !entry.checkpointed) {
        await this.checkpoint(entry);
        durable = durable && Boolean(entry.checkpointed);
      }
    }
    return durable;
  }

  startRecovery(enabled: () => boolean, openProjects: () => string | string[] | null): void {
    const tick = () => { void this.recover(enabled(), openProjects()); };
    this.recoveryTimer = setInterval(tick, 5_000);
    tick();
  }

  stopRecovery(): void {
    clearInterval(this.recoveryTimer);
  }

  async recover(enabled: boolean, projectDirs: string | string[] | null): Promise<void> {
    for (const entry of [...this.jobs.values()]) {
      if (entry.recovery && !entry.busy && !entry.checkpointWrite && this.deps.recovery!.expired(entry.recovery)) {
        this.jobs.delete(entry.id);
        await this.finishRecovery(entry).catch(() => this.jobs.set(entry.id, entry));
      }
    }
    if (!enabled) return;
    await Promise.all([...this.jobs.values()].map(async (entry) => {
      if (!entry.recovery || entry.busy || this.deps.recovery!.expired(entry.recovery) ||
          entry.recovery.terminal || entry.status === "failed" || entry.status === "canceled") return;
      const importNow = [projectDirs].flat().includes(entry.recovery.target.projectDir);
      if (entry.files && entry.checkpointed && !importNow) return;
      await this.run(entry, false, !importNow).catch(() => undefined);
    }));
  }

  /**
   * `args` is the generate request; the provider's model with `args.model` runs (its default when omitted).
   * `target` is asked for only once the key is known to be usable; `images`, when given, then reads the
   * request's input images (it replaces `args.images`, which a caller outside the app cannot supply as bytes).
   */
  async submit(request: {
    provider: ByokProvider;
    args: Record<string, unknown>;
    source: ByokSource;
    target: () => Promise<ByokTarget>;
    images?: (target: ByokTarget, spec: ImageSpec) => Promise<ByokImage[]>;
  }): Promise<ByokResult> {
    const { provider, args, source } = request;
    const flag = byokCloudOnlyFlag(args);
    if (flag) throw invalidInput(`\`${flag}\` is a Cloud option: BYOK jobs have no credits to estimate or cap.`);
    const { displayName } = byokCatalog[provider];
    const model = args.model === undefined ? byokDefaultModel(provider) : byokFindModel(provider, args.model);
    if (!model) throw invalidInput(`${displayName} does not offer ${String(args.model)}.`);
    const input: Record<string, unknown> = { model: model.id };
    for (const field of Object.keys(model.input)) if (args[field] !== undefined) input[field] = args[field];

    const spec = (model.input as { images?: ImageSpec }).images;
    if (args.images !== undefined && !spec) throw invalidInput(`${model.displayName} takes no images.`);

    const key = await this.key(provider, source);
    const target = await request.target();
    if (request.images && args.images !== undefined) input.images = await request.images(target, spec!);
    const record = inputRecord(input);
    const id = BYOK_JOB_PREFIX + randomUUID();
    const createdAt = Date.now();
    let recovery: RecoveryRecord | undefined;
    if (target.kind === "library" && this.deps.recovery &&
        (this.deps.recovery.supports?.(provider) ?? (provider === "fal"))) {
      const projectId = await this.deps.projectId?.(target.projectDir);
      if (!projectId) throw invalidInput("Open the destination project before starting a paid job.");
      recovery = { id, provider, model: model.id, target: { ...target, projectId }, source, createdAt, ref: null, files: null };
      await this.deps.recovery.reserve(recovery);
    }
    let submitted: ProviderJob;
    try {
      // No abort signal: a caller that goes away must not leave a paid request half-sent.
      submitted = await this.measure(source, provider, model.id, "submit", () =>
        this.adapter(provider).submit(input, { credential: { provider, key } }));
    } catch (error) {
      const failure = providerFailure(error, provider);
      if (recovery && failure.reason !== "submit-unknown") await this.deps.recovery!.remove(id).catch(() => undefined);
      if (recovery && failure.reason === "submit-unknown") {
        this.jobs.set(id, { ...recovery, provider, input: { model: model.id }, recovery, status: "failed", assets: [], error: { code: failure.reason, message: failure.message } });
      }
      throw failure;
    }
    const entry: Entry = {
      id, provider, model: model.id, input: record, ref: submitted, target, source, createdAt, recovery,
      status: "queued", files: null, assets: [],
    };
    this.apply(entry, submitted);
    this.jobs.set(id, entry);
    if (recovery) {
      recovery.ref = submitted;
      recovery.files = entry.files;
      await this.checkpoint(entry);
    }
    // The job id must reach the caller even if the import fails: the next poll retries it.
    return entry.files ? this.run(entry, false, false).catch(() => this.result(entry)) : this.result(entry);
  }

  /** A job is visible only to the kind of caller that started it: agents never drive the desktop's jobs, nor the reverse. */
  async job(id: string, source: ByokSource, options: { cancel?: boolean } = {}): Promise<ByokResult> {
    const entry = this.jobs.get(id);
    if (!entry || entry.source !== source || (entry.recovery && this.deps.recovery!.expired(entry.recovery))) throw notFound();
    // Concurrent calls share one poll. A foreground caller can settle media downloaded by a background poll.
    if (options.cancel) {
      entry.polling?.abort();
      await entry.busy?.catch(() => undefined);
    }
    const shared = entry.busy;
    const result = await this.run(entry, options.cancel === true, false);
    return shared && entry.files && entry.pendingProject ? this.run(entry, false, false) : result;
  }

  private run(entry: Entry, cancel: boolean, background: boolean): Promise<ByokResult> {
    return (entry.busy ??= this.advance(entry, cancel, background).finally(() => {
      entry.busy = undefined;
    }));
  }

  /** The provider of a job still queued or running, for any source; null when none. */
  activeProvider(): ByokProvider | null {
    for (const entry of this.jobs.values()) if (entry.status === "queued" || entry.status === "running") return entry.provider;
    return null;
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
      return await this.measure("desktop", provider, null, "validate", () =>
        this.adapter(provider).validateCredential({ credential: { provider, key } }));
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
    const keyless = byokCatalog[provider].keyless;
    const key = await this.deps.credential(provider, source);
    if (key !== null && (key || keyless)) return key;
    const name = byokCatalog[provider].displayName;
    if (keyless) {
      const off = source === "local-agent" && (await this.deps.credential(provider, "desktop")) !== null;
      throw new ByokError("invalid-input", off ? "agent-access-off" : "no-credential", `${name} is off: turn it on in Settings → AI Providers${off ? ", and allow agent access for it" : ""}.`);
    }
    // The vault's null hides why; for an agent, a desktop key that exists means access is what is off. The key is never read out.
    if (source === "local-agent" && (await this.deps.credential(provider, "desktop"))) {
      throw new ByokError("invalid-input", "agent-access-off", `${name} has no usable key for agents: allow agent access for it in Settings → AI Providers.`);
    }
    throw new ByokError("invalid-input", "no-credential", `${name} has no usable key: save and enable one in Settings → AI Providers${source === "local-agent" ? ", and allow agent access for it" : ""}.`);
  }

  private async advance(entry: Entry, cancel: boolean, background: boolean): Promise<ByokResult> {
    if (!entry.checkpointed && entry.recovery) await this.checkpoint(entry);
    if (entry.files || entry.status === "succeeded") return background ? this.result(entry) : this.settle(entry);
    if (!entry.ref || entry.status === "failed" || entry.status === "canceled") return this.result(entry);

    const ref = entry.ref;
    const { provider, model, source } = entry;
    const controller = new AbortController();
    if (!cancel) entry.polling = controller;
    const adapter = this.adapter(entry.provider);
    try {
      const options = { credential: { provider, key: await this.key(provider, source) }, signal: controller.signal };
      if (cancel) {
        const outcome = await this.measure(source, provider, model, "cancel", () => adapter.cancel(ref, options));
        if (outcome === "cancelled") {
          entry.status = "canceled";
          await this.finishRecovery(entry, true);
          return this.result(entry);
        }
        if (outcome === "cancellation-requested") {
          entry.note = "Cancellation was requested; the provider has not confirmed that the job stopped.";
          return this.result(entry);
        }
        if (outcome === "unavailable") throw new ProviderError("unavailable");
      }
      this.apply(entry, await this.measure(source, provider, model, "poll", () => adapter.poll(ref, options)));
    } catch (error) {
      if (error instanceof ProviderError && FATAL.has(error.code)) {
        entry.status = "failed";
        entry.error = { code: error.code === "invalid-input" ? "invalid-input" : "provider-failed", message: error.message };
        await this.finishRecovery(entry, true);
        return this.result(entry);
      }
      if (error instanceof ByokError) throw error;
      throw providerFailure(error);
    } finally {
      entry.polling = undefined;
    }
    if (entry.recovery && entry.files) {
      entry.pendingProject = entry.recovery.target.projectDir;
      entry.recovery.files = entry.files;
      entry.checkpointed = false;
      await this.checkpoint(entry);
    }
    return background ? this.result(entry) : this.settle(entry);
  }

  private apply(entry: Entry, job: ProviderJob): void {
    entry.ref = job;
    entry.status = job.status === "completed" ? "succeeded" : job.status;
    if (job.status !== "completed") return;
    const stem = STEM[byokFindModel(entry.provider, entry.model)?.capability ?? ""] ?? "image";
    entry.files = job.outputs.map(({ mediaType, bytes }) => ({
      filename: `${stem}.${EXTENSION[mediaType]}`,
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
        if (entry.recovery) {
          if (entry.source === "local-agent") await this.key(entry.provider, entry.source);
          if (await this.deps.projectId?.(target.projectDir) !== entry.recovery.target.projectId) {
            throw new DapiError("no-project", "The original project is unavailable.");
          }
        }
        const imported = await this.deps.importOutputs({
          jobId: entry.id,
          projectDir: target.projectDir,
          ...(entry.recovery && { projectId: entry.recovery.target.projectId }),
          path: target.path,
          provider: entry.provider,
          model: entry.model,
          input: entry.input,
          files,
        });
        entry.assets = imported;
        await this.finishRecovery(entry, true);
        entry.files = null;
        entry.pendingProject = undefined;
      } catch (error) {
        if (!(error instanceof Error && (error as { code?: unknown }).code === "no-project")) throw error;
        entry.pendingProject = target.projectDir;
      }
    }
    return this.result(entry);
  }

  private async checkpoint(entry: Entry): Promise<void> {
    const recovery = entry.recovery;
    if (!recovery) return;
    entry.checkpointWrite ??= (async () => {
      try {
        await this.deps.recovery!.write(recovery);
        entry.checkpointed = true;
        entry.note = undefined;
      } catch {
        entry.note = "Could not save this job for restart recovery.";
      }
    })().finally(() => { entry.checkpointWrite = undefined; });
    await entry.checkpointWrite;
  }

  private async finishRecovery(entry: Entry, terminal = false): Promise<void> {
    if (!entry.recovery) return;
    const recovery = this.deps.recovery!;
    if (terminal && recovery.complete) {
      const job = this.result(entry).job;
      await recovery.complete(entry.recovery, job);
      entry.recovery = { ...entry.recovery, ref: null, files: null, terminal: {
        status: job.status, assets: job.assets, error: job.error,
      } };
      return;
    }
    await recovery.remove(entry.id);
    entry.recovery = undefined;
  }

  private result(entry: Entry): ByokResult {
    const job: ByokJobView = {
      id: entry.id,
      provider: entry.provider,
      model: entry.model,
      input: entry.input,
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
