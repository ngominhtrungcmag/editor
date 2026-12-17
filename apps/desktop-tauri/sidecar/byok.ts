/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { BYOK_JOB_PREFIX, ByokError, DapiError, generatedPath, isByokJobId, isByokProvider } from "@diffusionstudio/dapi";
import { createProviderRegistry, ProviderError } from "@diffusionstudio/ai-providers";
import { ByokGateway } from "../../desktop/src/ai-providers/gateway";
import { BoundFalRecovery, type Binding } from "./byok-recovery";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { ByokImportRequest, ByokImportedFile } from "@diffusionstudio/dapi";

type CallHost = (method: string, data: unknown) => Promise<unknown>;
type Project = { dir: string; id: string };
type Request = { agent?: boolean; channel: string; data: unknown; directory: string; project: Project | null };

const defaultDestination = "Paid jobs on Tauri require the default project library destination.";
const manualRecoveryMessage = "The paid result could not be imported safely. Recover it from the fal.ai dashboard before submitting again.";
class ManualRecovery extends Error {
  constructor() {
    super(manualRecoveryMessage);
  }
}

export function createByok(registry = createProviderRegistry()) {
  const fal = registry.get("fal");
  const paidRegistry = new Map(registry);
  if (fal) paidRegistry.set("fal", {
    submit: async (input, options) => {
      // The gateway has synced the submission intent before invoking this adapter.
      const key = await credential("fal").catch(() => null);
      if (!key) throw new ProviderError("missing-credential");
      return fal.submit(input, { ...options, credential: { provider: "fal", key } });
    },
    poll: fal.poll.bind(fal),
    cancel: fal.cancel.bind(fal),
    validateCredential: fal.validateCredential.bind(fal),
  });

  let host: CallHost | undefined;
  let project: Project | null = null;
  let agent = false;
  let binding: Binding | undefined;
  let directory: string | undefined;
  const sessions = new Map<boolean, { generation: string; gateway: ByokGateway; recovery: BoundFalRecovery }>();

  async function credential(provider: string): Promise<string | null> {
    const key = await host!("byok.credential", { provider, ...(binding && { generation: binding.generation }) });
    return typeof key === "string" ? key : null;
  }

  async function renderer(tool: string, args: unknown): Promise<unknown> {
    const reply = await host!("byok.renderer", { tool, args }) as { ok: boolean; data?: unknown; error?: { code?: string } };
    if (!reply.ok && reply.error?.code === "unsupported") throw new ManualRecovery();
    if (!reply.ok) throw new DapiError("no-project", "Reopen the destination project to import this result.");
    return reply.data;
  }

  async function importOutputs(request: ByokImportRequest): Promise<ByokImportedFile[]> {
    const projectId = request.projectId;
    if (!projectId || project?.dir !== request.projectDir || project.id !== projectId) {
      throw new DapiError("no-project", "Reopen the destination project to import this result.");
    }
    if (!await credential(request.provider)) {
      throw new DapiError("unsupported", "The provider no longer allows agent access.");
    }
    // Keep the signed checkpoint and any completed bytes for legacy named destinations.
    if (request.path !== null) throw new ManualRecovery();
    const { files, ...metadata } = request;
    const transfer = crypto.randomUUID();
    let size = 0;
    const entries = files.map(({ bytes, ...file }) => {
      size += bytes.length;
      return { ...file, size: bytes.length };
    });
    if (size > 64 * 1024 * 1024) throw new DapiError("unsupported", "This result exceeds the desktop import limit.");
    await renderer("byok:import-start", { transfer, metadata: { ...metadata, projectId }, files: entries });
    for (const [index, file] of files.entries()) {
      for (let offset = 0; offset < file.bytes.length; offset += 32 * 1024) {
        const bytes = Buffer.from(file.bytes.subarray(offset, offset + 32 * 1024)).toString("base64");
        await renderer("byok:import-chunk", { transfer, index, offset, bytes });
      }
    }
    const jobId = request.jobId.slice(BYOK_JOB_PREFIX.length);
    return await renderer("byok:import-finish", { transfer, paid: {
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
    const { data, channel } = params;
    host = callHost;
    project = params.project;
    agent = params.agent === true;
    const source = agent ? "local-agent" : "desktop";
    try {
      if (directory && directory !== params.directory) throw new Error("Invalid host directory.");
      directory = params.directory;
      if (!agent && channel === "credentials:test" && fields(data, ["provider"]) && isByokProvider(data.provider) && data.provider !== "apple") {
        const validator = new ByokGateway({ registry, credential, importOutputs });
        return { data: { result: await validator.validateCredential(data.provider) } };
      }
      if (channel === "credentials:test") throw new DapiError("invalid-input", "Invalid credential test.");
      if (channel === "byok:generate" && fields(data, ["provider", "input", "target"]) &&
          isByokProvider(data.provider) && data.provider !== "fal") {
        throw new DapiError("unsupported", "This provider has no durable paid-job recovery on Tauri.");
      }
      if (channel === "byok:generate" && fields(data, ["provider", "input", "target"]) &&
          ((record(data.target) && Object.hasOwn(data.target, "path") && data.target.path !== null) ||
           (record(data.input) && Object.hasOwn(data.input, "output")))) {
        return { error: { code: "invalid-input", message: defaultDestination } };
      }
      if (channel === "byok:diagnostics" && data === null) {
        return { data: sessions.get(agent)?.gateway.diagnostics(source) ?? [] };
      }
      const current = await host!("byok.binding", { provider: "fal" });
      if (!record(current) || typeof current.generation !== "string" || typeof current.seal !== "string") {
        if (channel === "byok:jobs" && data === null) return { data: [] };
        throw new ByokError("invalid-input", "no-credential", "The provider is unavailable for this source.");
      }
      binding = { generation: current.generation, seal: current.seal };
      let session = sessions.get(agent);
      if (!session || session.generation !== binding.generation) {
        const recovery = new BoundFalRecovery(join(directory, "byok-recovery", agent ? "agent" : "desktop"), source, () => binding);
        const gateway = new ByokGateway({
          registry: paidRegistry,
          credential: async (provider, source) => {
            if (source !== (agent ? "local-agent" : "desktop") && !(agent && source === "desktop")) return null;
            return credential(provider);
          },
          importOutputs,
          recovery,
          projectId: async (dir) => project?.dir === dir ? project.id : undefined,
        });
        await gateway.restore();
        session = { generation: binding.generation, gateway, recovery };
        sessions.set(agent, session);
      }
      const { gateway, recovery } = session;
      if (channel === "byok:jobs" && data === null) {
        const jobs = gateway.list(source);
        const visible = agent ? jobs.filter((job) => project !== null && recovery.belongsToProject(job.id, project)) : jobs;
        return { data: visible.map((job) => {
          if ((job.status === "queued" || job.status === "running") && !recovery.hasReference(job.id)) {
            job = { ...job, status: "failed", error: { code: "submit-unknown", message: "The provider reference could not be saved." } };
          }
          if (!agent && job.pendingProject && project && recovery.hasNamedDestination(job.id, project)) {
            return { ...job, error: { code: "manual-recovery", message: manualRecoveryMessage } };
          }
          return agent ? { id: job.id, status: job.status, ...(job.error && { error: { code: job.error.code } }) } : job;
        }) };
      }
      if (channel === "byok:job" && fields(data, ["id"], ["cancel"]) && isByokJobId(data.id) &&
          (!Object.hasOwn(data, "cancel") || typeof data.cancel === "boolean")) {
        if (!recovery.hasReference(data.id) && !gateway.list(source).some((job) => job.id === data.id &&
            (job.status === "succeeded" || job.status === "failed" || job.status === "canceled"))) {
          throw new DapiError("not-found", "The paid job is unavailable for this credential.");
        }
        const { job } = data.cancel === true
          ? await gateway.job(data.id, source, { cancel: true })
          : await poll(gateway, data.id, source);
        return { data: job };
      }
      if (channel === "byok:generate" && fields(data, ["provider", "input", "target"]) &&
          data.provider === "fal" && record(data.input) &&
          fields(data.target, ["kind", "projectDir", "path"]) && data.target.kind === "library" &&
          project && data.target.projectDir === project.dir && data.target.path === null) {
        if (data.input.images !== undefined) throw new DapiError("unsupported", "BYOK image inputs are unavailable on this desktop.");
        const target = { kind: "library" as const, projectDir: project.dir, projectId: project.id, path: data.target.path };
        const { job } = await gateway.submit({
          provider: data.provider, args: data.input, source, target: async () => target,
        });
        if ((job.status === "queued" || job.status === "running") && !recovery.hasReference(job.id)) {
          throw new ByokError("unsupported", "submit-unknown", "The provider reference could not be saved.");
        }
        return { data: job };
      }
      throw new DapiError("invalid-input", "Invalid desktop BYOK request.");
    } catch (error) {
      if (error instanceof ManualRecovery) return { error: { code: "manual-recovery", message: error.message } };
      if (error instanceof ByokError) return { error: { code: error.reason } };
      if (error instanceof DapiError) return { error: { code: error.code } };
      return { error: { code: "unavailable" } };
    } finally {
      binding = undefined;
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

