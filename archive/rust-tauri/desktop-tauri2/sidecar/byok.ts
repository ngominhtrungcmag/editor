/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { BYOK_JOB_PREFIX, BYOK_PROVIDER_IDS, byokCatalog, ByokError, DapiError, generatedPath, isByokJobId, isByokProvider } from "@diffusionstudio/dapi";
import { createProviderRegistry, ProviderError } from "@diffusionstudio/ai-providers";
import { ByokGateway } from "../../../packages/desktop-host/src/ai-providers/gateway";
import { BoundProviderRecovery, readPaidRelocations, type Binding, type PaidProvider, type PaidRelocation } from "./byok-recovery";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { ByokImportRequest, ByokImportedFile, ByokJobView } from "@diffusionstudio/dapi";

type CallHost = (method: string, data: unknown) => Promise<unknown>;
type Project = { dir: string; id: string; folderIdentity?: string | null };
type Request = { agent?: boolean; channel: string; data: unknown; directory: string; project: Project | null };

const defaultDestination = "Paid jobs on Tauri require the default project library destination.";
const manualRecoveryMessage = (provider: PaidProvider) =>
  `The paid result could not be imported safely. Recover it from the ${byokCatalog[provider].displayName} dashboard before submitting again.`;
class ManualRecovery extends Error {
  constructor(provider: PaidProvider) {
    super(manualRecoveryMessage(provider));
  }
}

export function createByok(registry = createProviderRegistry()) {
  const providers = BYOK_PROVIDER_IDS.filter((provider): provider is PaidProvider => provider !== "apple" && registry.has(provider));
  const paidRegistry = new Map(providers.map((provider) => {
    const adapter = registry.get(provider)!;
    return [provider, {
      ...adapter,
      submit: async (input, options) => {
        // Recheck the bound credential after the gateway syncs the submission intent.
        const key = await credential(provider).catch(() => null);
        if (!key) throw new ProviderError("missing-credential");
        return adapter.submit(input, { ...options, credential: { provider, key } });
      },
    } satisfies typeof adapter] as const;
  }));

  let host: CallHost | undefined;
  let project: Project | null = null;
  let agent = false;
  let directory: string | undefined;
  let relocations: PaidRelocation[] = [];
  let relocationState = "[]";
  type Session = { generation: string; gateway: ByokGateway; recovery: BoundProviderRecovery };
  const sessions = new Map<string, Session>();
  const bindings = new Map<string, Binding>();
  let checkpointFlush: Promise<boolean> | undefined;
  const scoped = (provider: string) => `${agent ? "agent" : "desktop"}:${provider}`;

  async function credential(provider: string): Promise<string | null> {
    const binding = bindings.get(scoped(provider));
    const key = await host!("byok.credential", { provider, ...(binding && { generation: binding.generation }) });
    return typeof key === "string" ? key : null;
  }

  async function flushCheckpoints(): Promise<boolean> {
    checkpointFlush ??= (async () => {
      for (const { gateway } of sessions.values()) {
        if (!await gateway.flushCheckpoints()) return false;
      }
      return true;
    })().finally(() => { checkpointFlush = undefined; });
    // Return before the host RPC deadline even if a filesystem write stalls.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        checkpointFlush,
        new Promise<boolean>((resolve) => { timeout = setTimeout(() => resolve(false), 5_000); }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  function recoveryFor(provider: PaidProvider, binding: Binding): BoundProviderRecovery {
    const root = join(directory!, "byok-recovery", agent ? "agent" : "desktop");
    return new BoundProviderRecovery(provider === "fal" ? root : join(root, provider),
      agent ? "local-agent" : "desktop", () => binding, provider, relocations);
  }

  async function sessionFor(provider: PaidProvider): Promise<Session | undefined> {
    const key = scoped(provider);
    const current = await host!("byok.binding", { provider });
    if (!record(current) || typeof current.generation !== "string" || typeof current.seal !== "string") {
      sessions.delete(key);
      return undefined;
    }
    bindings.set(key, { generation: current.generation, seal: current.seal });
    const existing = sessions.get(key);
    if (existing?.generation === current.generation) return existing;
    const source = agent ? "local-agent" : "desktop";
    const recovery = recoveryFor(provider, { generation: current.generation, seal: current.seal });
    const gateway = new ByokGateway({
      registry: paidRegistry,
      credential: (id, requested) => requested === source ? credential(id) : Promise.resolve(null),
      importOutputs, recovery,
      projectId: async (dir) => project?.dir === dir ? project.id : undefined,
    });
    await gateway.restore();
    const session = { generation: current.generation, gateway, recovery };
    sessions.set(key, session);
    return session;
  }

  async function renderer(provider: PaidProvider, tool: string, args: unknown): Promise<unknown> {
    const reply = await host!("byok.renderer", { tool, args }) as { ok: boolean; data?: unknown; error?: { code?: string } };
    if (!reply.ok && reply.error?.code === "unsupported") throw new ManualRecovery(provider);
    if (!reply.ok) throw new DapiError("no-project", "Reopen the destination project to import this result.");
    return reply.data;
  }

  async function importOutputs(request: ByokImportRequest): Promise<ByokImportedFile[]> {
    const { provider, projectId } = request;
    if (provider === "apple") throw new DapiError("unsupported", "Invalid paid output provider.");
    if (!projectId || project?.dir !== request.projectDir || project.id !== projectId ||
        !sessions.get(scoped(provider))?.recovery.canImport(request.jobId, project)) {
      throw new DapiError("no-project", "Reopen the destination project to import this result.");
    }
    if (!await credential(request.provider)) {
      throw new DapiError("unsupported", "The provider no longer allows agent access.");
    }
    // Keep the signed checkpoint and any completed bytes for legacy named destinations.
    if (request.path !== null) throw new ManualRecovery(provider);
    const { files, ...metadata } = request;
    const transfer = randomUUID();
    let size = 0;
    const entries = files.map(({ bytes, ...file }) => {
      size += bytes.length;
      return { ...file, size: bytes.length };
    });
    if (size > 64 * 1024 * 1024) throw new DapiError("unsupported", "This result exceeds the desktop import limit.");
    await renderer(provider, "byok:import-start", { transfer, metadata: { ...metadata, projectId }, files: entries });
    for (const [index, file] of files.entries()) {
      for (let offset = 0; offset < file.bytes.length; offset += 32 * 1024) {
        const bytes = Buffer.from(file.bytes.subarray(offset, offset + 32 * 1024)).toString("base64");
        await renderer(provider, "byok:import-chunk", { transfer, index, offset, bytes });
      }
    }
    const jobId = request.jobId.slice(BYOK_JOB_PREFIX.length);
    return await renderer(provider, "byok:import-finish", { transfer, paid: {
      projectDir: request.projectDir, projectId, jobId,
      files: files.map(({ filename, bytes }, index) => ({
        name: generatedPath(`image-${jobId}`, filename, index, files.length),
        size: bytes.length,
        digest: createHash("sha256").update(bytes).digest("base64"),
      })),
    } }) as ByokImportedFile[];
  }

  async function poll(gateway: ByokGateway, id: string, source: "desktop" | "local-agent") {
    const pending = gateway.job(id, source);
    // Attach both handlers before asking the host about cancellation. Cancellation
    // aborts the adapter's active poll through the shared gateway.
    const settled = pending.then((result) => ({ result }), () => ({ result: null }));
    const tick = Symbol();
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const next = await Promise.race([
        settled,
        new Promise<typeof tick>((resolve) => { timer = setTimeout(() => resolve(tick), 100); }),
      ]);
      clearTimeout(timer);
      if (next !== tick) return pending;
      const cancel = await host!("byok.cancel-pending", null).catch(() => false);
      if (cancel === true) return gateway.job(id, source, { cancel: true });
    }
  }

  return async (params: Request, callHost: CallHost) => {
    if (host) return { error: { code: "byok-host-busy" } };
    const { data, channel } = params;
    host = callHost;
    project = params.project;
    agent = params.agent === true;
    const source = agent ? "local-agent" : "desktop";
    try {
      if (directory && directory !== params.directory) throw new Error("Invalid host directory.");
      directory = params.directory;
      if (channel === "credentials:test") {
        if (agent || !fields(data, ["provider"]) || !isByokProvider(data.provider) || data.provider === "apple") {
          throw new DapiError("invalid-input", "Invalid credential test.");
        }
        const validator = new ByokGateway({ registry, credential, importOutputs });
        return { data: { result: await validator.validateCredential(data.provider) } };
      }
      // Flush before changing credential or relocation state, which can replace sessions.
      if (!await flushCheckpoints()) {
        return { error: { code: "checkpoint-pending", message: "A paid job is still waiting to be saved. Retry before quitting or submitting again." } };
      }
      if (channel === "byok:flush-checkpoints" && data === null) return { data: true };

      const journal = await readPaidRelocations(directory);
      const state = JSON.stringify(journal);
      if (state !== relocationState) {
        relocations = journal;
        relocationState = state;
        sessions.clear();
      }
      if (channel === "byok:relocation-check" && data === null && project) {
        const ids: string[] = [];
        for (const provider of providers) {
          const binding = await host!("byok.binding", { provider });
          if (!record(binding) || typeof binding.generation !== "string" || typeof binding.seal !== "string") continue;
          const recovery = recoveryFor(provider, { generation: binding.generation, seal: binding.seal });
          await recovery.load(true);
          ids.push(...recovery.pendingIds(project));
        }
        return { data: ids };
      }
      if (channel === "byok:diagnostics" && data === null) {
        return { data: providers.flatMap((provider) => sessions.get(scoped(provider))?.gateway.diagnostics(source) ?? []).slice(-100) };
      }
      if (channel === "byok:jobs" && data === null) {
        const visible: ByokJobView[] = [];
        for (const provider of providers) {
          const session = await sessionFor(provider);
          if (!session) continue;
          const { gateway, recovery } = session;
          for (let job of gateway.list(source)) {
            if (agent && (!project || !recovery.belongsToProject(job.id, project) || !recovery.canImport(job.id, project))) continue;
            if ((job.status === "queued" || job.status === "running") && !recovery.hasReference(job.id)) {
              job = { ...job, status: "failed", error: { code: "submit-unknown", message: "The provider reference could not be saved." } };
            }
            if (!agent && job.pendingProject && project && recovery.hasNamedDestination(job.id, project)) {
              job = { ...job, error: { code: "manual-recovery", message: manualRecoveryMessage(provider) } };
            }
            visible.push({ ...job, input: { model: job.model }, assets: [] });
          }
        }
        const needsRecovery = (job: ByokJobView) => job.status === "queued" || job.status === "running" ||
          !!job.pendingProject || job.error?.code === "submit-unknown";
        visible.sort((a, b) => Number(needsRecovery(b)) - Number(needsRecovery(a)) || b.createdAt - a.createdAt);
        const history = [];
        let size = 0;
        for (const job of visible.slice(0, 40)) {
          const summary = agent ? { id: job.id, status: job.status, ...(job.error && { error: { code: job.error.code } }) } : job;
          size += Buffer.byteLength(JSON.stringify(summary)) + 1;
          if (size > 48 * 1024) break;
          history.push(summary);
        }
        return { data: history };
      }
      if (channel === "byok:job" && fields(data, ["id"], ["cancel"]) && isByokJobId(data.id) &&
          (!Object.hasOwn(data, "cancel") || typeof data.cancel === "boolean")) {
        const activeProvider = providers.find((provider) => sessions.get(scoped(provider))?.gateway.list(source).some((job) => job.id === data.id));
        for (const provider of activeProvider ? [activeProvider] : providers) {
          const session = await sessionFor(provider);
          if (!session) continue;
          const { gateway, recovery } = session;
          const job = gateway.list(source).find((job) => job.id === data.id);
          if (!job) continue;
          if ((agent && (!project || !recovery.belongsToProject(job.id, project))) || !recovery.canImport(job.id, project)) break;
          if (!recovery.hasReference(job.id) && (job.status === "running" || job.status === "queued")) break;
          return { data: (data.cancel === true
            ? await gateway.job(job.id, source, { cancel: true })
            : await poll(gateway, job.id, source)).job };
        }
        throw new DapiError("not-found", "The paid job is unavailable for this credential or project.");
      }
      if (channel === "byok:generate" && fields(data, ["provider", "input", "target"]) &&
          isByokProvider(data.provider) && record(data.input)) {
        const provider = data.provider;
        if (provider === "apple") throw new DapiError("unsupported", "Use Apple tools from the editor.");
        if (!project || !fields(data.target, ["kind", "projectDir", "path"]) || data.target.kind !== "library" ||
            data.target.projectDir !== project.dir || data.target.path !== null || Object.hasOwn(data.input, "output")) {
          return { error: { code: "invalid-input", message: defaultDestination } };
        }
        const session = await sessionFor(provider);
        if (!session) throw new ByokError("invalid-input", "no-credential", "The provider is unavailable for this source.");
        const { gateway } = session;
        const target = { kind: "library" as const, projectDir: project.dir, projectId: project.id, path: null };
        const { job } = await gateway.submit({
          provider, args: data.input, source, target: async () => target,
          images: async (_target, spec) => {
            const images = data.input as Record<string, unknown>;
            if (!Array.isArray(images.images) || images.images.length < spec.min || images.images.length > spec.max) {
              throw new DapiError("invalid-input", "Invalid references for this model.");
            }
            let total = 0;
            const files = [];
            for (const [index, image] of images.images.entries()) {
              if (!fields(image, ["size", "mediaType"], ["src"]) || typeof image.size !== "number" ||
                  !Number.isSafeInteger(image.size) || image.size < 1 || image.size > spec.maxBytes ||
                  typeof image.mediaType !== "string" || !spec.mediaTypes.includes(image.mediaType) ||
                  (total += image.size) > spec.maxTotalBytes) throw new DapiError("invalid-input", "Invalid reference media.");
              const bytes = new Uint8Array(image.size);
              for (let offset = 0; offset < bytes.length; offset += 32 * 1024) {
                const encoded = await host!("byok.input-chunk", { index, offset });
                const chunk = typeof encoded === "string" ? Buffer.from(encoded, "base64") : null;
                if (chunk?.length !== Math.min(32 * 1024, bytes.length - offset)) {
                  throw new DapiError("invalid-input", "Incomplete reference media.");
                }
                bytes.set(chunk, offset);
              }
              files.push({ bytes, mediaType: image.mediaType, ...(typeof image.src === "string" && { src: image.src }) });
            }
            return files;
          },
        });
        return { data: job };
      }
      throw new DapiError("invalid-input", "Invalid desktop BYOK request.");
    } catch (error) {
      if (error instanceof ManualRecovery) return { error: { code: "manual-recovery", message: error.message } };
      if (error instanceof ByokError) return { error: { code: error.reason } };
      if (error instanceof DapiError) return { error: { code: error.code } };
      return { error: { code: "unavailable" } };
    } finally {
      bindings.clear();
      agent = false;
      host = undefined;
      project = null;
    }
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && Object.getPrototypeOf(value) === Object.prototype;
}

function fields(value: unknown, required: string[], optional: string[] = []): value is Record<string, unknown> {
  return record(value) && required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
}
