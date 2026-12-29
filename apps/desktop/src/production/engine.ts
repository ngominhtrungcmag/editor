/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { CreativeIntent, DapiError, ReviewAnswer, ShotContract } from "@orbital/dapi";
import { judgeShot, planFrames, requirementsFor, shotState, stuck } from "./judge";
import { assetPath, fileHash, insideProject, sourceRevision } from "./source";

import type { ProductionFramesRequest, ProductionFramesResult, ProductionVideoFramesRequest, ProductionVideoFramesResult, ProductionView, Reference, ReviewImage, ReviewOutcome, ReviewRequest, ShotView, ToolResult, VisualReviewer } from "@orbital/dapi";
import type { ProductionApi } from "./api";
import type { EvidenceRecord, NewEvidence, ProductionRow, ProductionStore, RenderFacts, ShotRow, StoredRender } from "./store";

export type ProductionImage = { frame: number; png: Uint8Array };
export type ProductionEngineDeps = {
  frames(req: ProductionFramesRequest, projectDir: string, signal: AbortSignal): Promise<ProductionFramesResult>;
  videoFrames(req: ProductionVideoFramesRequest, projectDir: string, signal: AbortSignal): Promise<ProductionVideoFramesResult>;
  reviewer: VisualReviewer;
  confirm(message: string, detail: string): Promise<boolean>;
  decodeImage?(png: Uint8Array): { width: number; height: number; pixels: Uint8Array } | null;
  changed?(projectDir: string): void;
  version: string;
};
type ProductionArgs = { operation: string; dir: string; productionId?: string; intent?: CreativeIntent; shots?: ShotContract[]; path?: string };
type ShotArgs = { operation: string; dir: string; productionId?: string; shotId?: string };

const HEIGHT = 720;
const TEXT_SOURCE = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|css|scss|html|mdx?|svg|txt|toml|glsl|wgsl)$/i;
const sha256 = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const jsonHash = (value: unknown) => sha256(JSON.stringify(value));
const intentOf = (production: ProductionRow): CreativeIntent => JSON.parse(production.intent) as CreativeIntent;
const contractOf = (shot: ShotRow): ShotContract => JSON.parse(shot.contract) as ShotContract;
const previewEvidence = (rows: EvidenceRecord[]) => rows.filter(row => row.kind === "preview-frame");
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const toolImages = (images: ProductionImage[]) => images.map(({ frame, png }) => ({ timecode: `${frame}f`, png }));

function checkSignal(signal: AbortSignal): void {
  if (signal.aborted) throw new DapiError("canceled", "Production operation was canceled");
}

export class ProductionEngine implements ProductionApi {
  private readonly queue = new Map<string, { done: Promise<unknown>; abort: AbortController }>();
  private readonly store: ProductionStore;
  private readonly deps: ProductionEngineDeps;

  constructor(store: ProductionStore, deps: ProductionEngineDeps) {
    this.store = store;
    this.deps = deps;
  }

  private serial<T>(id: string, signal: AbortSignal, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const previous = this.queue.get(id);
    const abort = previous?.abort ?? new AbortController();
    const stop = AbortSignal.any([abort.signal, signal]);
    const done = (previous?.done.catch(() => {}) ?? Promise.resolve()).then(() => {
      checkSignal(stop);
      return task(stop);
    });
    this.queue.set(id, { done, abort });
    const clear = () => { if (this.queue.get(id)?.done === done) this.queue.delete(id); };
    void done.then(clear, clear);
    return done;
  }

  private async production(dir: string, id?: string): Promise<ProductionRow> {
    const project = await realpath(dir);
    const production = id ? this.store.production(id) : this.store.byProject(project);
    if (!production || production.project !== project) throw new DapiError("not-found", "No matching production for this project");
    return production;
  }

  private async fresh(id: string): Promise<ProductionRow> {
    const production = this.store.production(id);
    if (production.state === "CANCELLED") return production;
    const revision = await sourceRevision(production.project);
    if (this.store.production(id).sourceRevision === revision.hash) return this.store.production(id);
    this.store.syncRevision(id, revision.hash);
    this.changed(id);
    return this.store.production(id);
  }

  private async assertRevision(production: ProductionRow, signal: AbortSignal): Promise<void> {
    checkSignal(signal);
    const latest = await this.fresh(production.id);
    checkSignal(signal);
    if (latest.sourceRevision !== production.sourceRevision) throw new DapiError("busy", "Project source changed during this operation; render the current revision");
    if (latest.state === "CANCELLED") throw new DapiError("canceled", "Production was canceled");
  }

  private changed(id: string): void {
    this.deps.changed?.(this.store.production(id).project);
  }

  private currentView(id: string): ProductionView {
    const production = this.store.production(id);
    const shots: ShotView[] = this.store.shots(id).map(shot => {
      const render = this.store.latestRender(id, shot.id);
      const records = render ? previewEvidence(render.evidence) : [];
      const stored = this.store.reviewStatus(id, shot.id);
      const review = stored?.render_job === render?.job.id ? stored : null;
      const retry = this.store.retryStatus(id, shot.id);
      const canDecide = production.state === "SHOTS" && shot.state === "NEEDS_HUMAN_REVIEW" && shot.sourceRevision === production.sourceRevision && !!review;
      return {
        id: shot.id, state: shot.state, contract: contractOf(shot), retries: { used: retry.spent, budget: retry.budget },
        render: render ? {
          job: render.job.id, sourceRevision: shot.sourceRevision, createdAt: records[0]?.created_at ?? render.job.startedAt,
          width: render.facts.frames.width, height: render.facts.frames.height,
          pictures: records.map(row => ({ evidenceId: row.id, frame: row.frame, timeSeconds: row.time_seconds, why: render.facts.plan.find(item => item.frame === row.frame)?.why ?? null })),
        } : null,
        review: review ? { gates: review.results, reviewer: review.reviewer, hold: review.reason, createdAt: review.created_at } : null,
        decisions: { approve: canDecide, reject: canDecide, grantRetries: production.state === "SHOTS" && shot.state === "BLOCKED" && !!this.store.retryHold(id, shot.id) },
      };
    });
    const running = this.store.running(id);
    const waiting = (job: NonNullable<typeof running>) => ({ kind: job.kind, shot: job.shotId, startedAt: job.startedAt });
    const decisions = { approvePlan: production.state === "PLAN_REVIEW", approveFinal: false };
    const missing = shots.filter(shot => shot.state !== "APPROVED").map(shot => `${shot.id}: ${shot.state}`);
    if (production.state === "BRIEF" || decisions.approvePlan) missing.unshift("Approve a production plan");
    else if (production.state !== "APPROVED" && !shots.some(shot => shot.state !== "APPROVED")) missing.push("Finalize and approve the export");
    const value: Omit<ProductionView, "stateHash"> = { id, state: production.state, intent: intentOf(production), sourceRevision: production.sourceRevision,
      shots, gates: [], running: running ? waiting(running) : null, interrupted: this.store.interrupted(id).map(waiting),
      checkpoints: this.store.checkpoints(id), history: this.store.history(id), usage: this.store.usage(id), decisions, missing };
    return { ...value, stateHash: jsonHash({ value, contractHash: production.contractHash }) };
  }

  async view(dir: string, productionId?: string): Promise<ProductionView | null> {
    const production = productionId ? await this.production(dir, productionId) : this.store.byProject(await realpath(dir));
    if (!production) return null;
    await this.fresh(production.id);
    return this.currentView(production.id);
  }

  private async confirmState(id: string, stateHash: string, title: string, detail: string): Promise<ProductionRow> {
    await this.fresh(id);
    if (this.currentView(id).stateHash !== stateHash) throw new DapiError("busy", "The production changed; inspect the current state first");
    if (!await this.deps.confirm(title, detail)) throw new DapiError("canceled", "The decision was not confirmed");
    const production = await this.fresh(id);
    if (this.currentView(id).stateHash !== stateHash) throw new DapiError("busy", "The production changed while awaiting confirmation");
    return production;
  }

  async approvePlan(dir: string, stateHash: string, productionId?: string) {
    const { id } = await this.production(dir, productionId);
    return this.serial(id, new AbortController().signal, async signal => {
      await this.confirmState(id, stateHash, "Approve production plan?", "This approves the current intent and shot contracts for rendering.");
      checkSignal(signal);
      this.store.approvePlan(id, stateHash);
      this.changed(id);
      return this.currentView(id);
    });
  }

  async approveShot(dir: string, shotId: string, stateHash: string, approve: boolean, productionId?: string) {
    const { id } = await this.production(dir, productionId);
    return this.serial(id, new AbortController().signal, async signal => {
      const production = await this.confirmState(id, stateHash, approve ? "Approve shot?" : "Reject shot?", "This records your decision for the shown revision and gate results.");
      const checkpoint = approve ? await this.snapshot(production) : undefined;
      await this.assertRevision(production, signal);
      if (this.currentView(id).stateHash !== stateHash) throw new DapiError("busy", "The shot changed while awaiting confirmation");
      this.store.decideShot(id, shotId, approve, stateHash, checkpoint);
      this.changed(id);
      return this.currentView(id);
    });
  }

  async grantRetries(dir: string, shotId: string, stateHash: string, productionId?: string) {
    const { id } = await this.production(dir, productionId);
    return this.serial(id, new AbortController().signal, async signal => {
      await this.confirmState(id, stateHash, "Grant more retries?", "This adds five attempts for the blocked shot.");
      checkSignal(signal);
      this.store.grantRetries(id, shotId, stateHash);
      this.changed(id);
      return this.currentView(id);
    });
  }

  async approveFinal(_dir: string, _stateHash: string, _productionId?: string): Promise<ProductionView> {
    throw new DapiError("unsupported", "No verified final export is waiting for approval");
  }

  async restoreCheckpoint(_dir: string, _checkpointId: string, _stateHash: string, _productionId?: string): Promise<ProductionView> {
    throw new DapiError("unsupported", "Checkpoint restoration is unavailable");
  }

  async readEvidence(dir: string, evidenceId: string): Promise<Uint8Array> {
    const evidence = this.store.evidence(evidenceId);
    await this.production(dir, evidence.production_id);
    return this.artifactBytes(evidence);
  }

  private artifactBytes(evidence: EvidenceRecord): Uint8Array {
    if (!evidence.render_job || this.store.job(evidence.render_job).state !== "succeeded") throw new DapiError("not-found", "Evidence has no completed job");
    return this.store.readArtifact(evidence.artifact, evidence.content_hash);
  }

  async run(args: ProductionArgs, signal: AbortSignal): Promise<ToolResult<"production">> {
    checkSignal(signal);
    if (args.operation === "create") {
      const intent = CreativeIntent.parse(args.intent);
      const project = await realpath(args.dir);
      const revision = await sourceRevision(project);
      checkSignal(signal);
      const production = this.store.create(project, intent, revision.hash, []);
      this.changed(production.id);
      return this.currentView(production.id);
    }
    const { id } = await this.production(args.dir, args.productionId);
    if (args.operation === "status") {
      await this.fresh(id);
      return this.currentView(id);
    }
    if (args.operation === "cancel") {
      this.store.setProduction(id, "CANCELLED");
      this.queue.get(id)?.abort.abort();
      this.changed(id);
      return this.currentView(id);
    }
    return this.serial(id, signal, async stop => {
      await this.fresh(id);
      checkSignal(stop);
      switch (args.operation) {
        case "plan": {
          const contracts = args.shots?.map(contract => ShotContract.parse(contract));
          if (!contracts?.length || new Set(contracts.map(contract => contract.id)).size !== contracts.length) throw new DapiError("invalid-input", "Plan requires uniquely named shots");
          this.store.plan(id, contracts);
          this.changed(id);
          return { ...this.currentView(id), waitingForApproval: true };
        }
        case "resume": return { ...this.currentView(id), resumed: this.store.interrupted(id) };
        case "finalize": throw new DapiError("unsupported", "Final export review is unavailable");
        default: throw new DapiError("invalid-input", `Unknown production operation ${args.operation}`);
      }
    });
  }

  async shot(args: ShotArgs, signal: AbortSignal): Promise<ToolResult<"shot">> {
    checkSignal(signal);
    const { id } = await this.production(args.dir, args.productionId);
    if (args.operation === "list") {
      await this.fresh(id);
      return { shots: this.currentView(id).shots };
    }
    const shotId = args.shotId;
    if (!shotId) throw new DapiError("invalid-input", "This operation requires shotId");
    if (args.operation === "get" || args.operation === "brief") {
      await this.fresh(id);
      const shot = this.store.shot(id, shotId);
      const review = this.store.reviewStatus(id, shotId);
      if (args.operation === "get") return { shots: [shot], gates: review?.results ?? [] };
      const defects = review?.results.flatMap(gate => gate.defects) ?? [];
      return { shots: [{ ...shot, defects, reason: review?.reason ?? null }] };
    }
    return this.serial(id, signal, async stop => {
      const production = await this.fresh(id);
      const shot = this.store.shot(id, shotId);
      if (production.state !== "SHOTS") throw new DapiError("invalid-input", "Approve the production plan before working on shots");
      if (args.operation === "render") return this.renderShot(production, shot, stop);
      if (args.operation === "review") return this.reviewShot(production, shot, stop);
      throw new DapiError("invalid-input", `Unknown shot operation ${args.operation}`);
    });
  }

  private images(render: StoredRender): ProductionImage[] {
    return previewEvidence(render.evidence).map(record => {
      if (record.frame === null) throw new DapiError("invalid-input", "Preview evidence is missing its frame number");
      return { frame: record.frame, png: this.artifactBytes(record) };
    });
  }

  private async snapshot(production: ProductionRow): Promise<Record<string, string>> {
    const revision = await sourceRevision(production.project);
    if (revision.hash !== production.sourceRevision) throw new DapiError("busy", "Project source changed before checkpoint");
    const files: Record<string, string> = Object.create(null);
    for (const name of revision.files) {
      if (!TEXT_SOURCE.test(extname(name))) continue;
      const path = resolve(production.project, name);
      if (!insideProject(production.project, path) || await realpath(path) !== path) throw new DapiError("invalid-input", "Checkpoint path is outside the project");
      files[name] = (await readFile(path)).toString("base64");
    }
    return files;
  }

  private async references(root: string, items: Reference[]): Promise<{ hashes: Record<string, string>; pictures: ReviewImage[] }> {
    const hashes: Record<string, string> = Object.create(null);
    const pictures: ReviewImage[] = [];
    for (const item of items) {
      const path = resolve(root, item.path);
      const canonical = await realpath(path);
      if (!insideProject(root, canonical)) throw new DapiError("invalid-input", "Reference must stay inside the project");
      hashes[item.path] = await fileHash(canonical);
      if (/\.png$/i.test(canonical)) pictures.push({ kind: "reference", label: `${item.kind}: ${item.path}`, png: await readFile(canonical) });
    }
    return { hashes, pictures };
  }

  private async renderShot(production: ProductionRow, shot: ShotRow, signal: AbortSignal): Promise<ToolResult<"shot">> {
    const id = production.id;
    const latest = this.store.latestRender(id, shot.id);
    if (shot.state === "BLOCKED" && (shot.sourceRevision === production.sourceRevision || this.store.retryHold(id, shot.id))) throw new DapiError("invalid-input", "Shot is blocked; correct its source or ask a person to grant retries");
    if (latest && shot.sourceRevision === production.sourceRevision && shot.state !== "STALE") {
      if (shot.state === "REVISION") throw new DapiError("invalid-input", "Change the source before rendering another revision");
      return { shots: [shot], images: toolImages(this.images(latest)), samples: latest.facts.plan };
    }
    checkSignal(signal);
    const contract = contractOf(shot);
    const request = { scene: contract.scene, subjects: contract.subjects, height: HEIGHT };
    const track = { from: contract.start, to: contract.end };
    const job = this.store.startJob(id, shot.id, "render", shot.state);
    this.changed(id);
    try {
      const measured = await this.deps.frames({ ...request, frames: [], track }, production.project, signal);
      await this.assertRevision(production, signal);
      const defects = this.store.reviewStatus(id, shot.id)?.results.flatMap(gate => gate.defects) ?? [];
      const approved = shot.state === "STALE" && latest && this.store.approvedJob(id, shot.id) === latest.job.id ? latest : null;
      if (approved) this.images(approved);
      const plan = approved?.facts.plan ?? planFrames(contract, measured.tracks, defects);
      const captured = await this.deps.frames({ ...request, frames: plan.map(item => item.frame), track: null }, production.project, signal);
      const { images: captures, ...observations } = captured;
      const observationsForRender = { ...observations, tracks: measured.tracks, issues: [...new Map([...measured.issues, ...observations.issues].map(issue => [JSON.stringify(issue), issue])).values()] };
      const knownPictures = Object.fromEntries(this.store.evidenceForProject(production.project).map(row => [row.id, row.content_hash]));
      Object.assign(knownPictures, (await this.references(production.project, [...intentOf(production).references, ...contract.references])).hashes);
      const fullFrameHashes: Record<string, string> = Object.create(null);
      for (const image of captured.fullFrameImages) {
        const path = assetPath(production.project, image.assetPath);
        if (path) fullFrameHashes[image.assetPath] = await fileHash(path);
      }
      await this.assertRevision(production, signal);
      const facts: RenderFacts = { frames: observationsForRender, plan, fullFrameHashes, knownPictures };
      const images = captures.filter(item => item.pass === undefined);
      const records: NewEvidence[] = images.map(image => {
        const artifact = this.store.artifact(image.png);
        return { id: randomUUID(), productionId: id, shotId: shot.id, kind: "preview-frame", sourceRevision: production.sourceRevision, contractHash: production.contractHash,
          frame: image.frame, contentHash: artifact.hash, artifact: artifact.path, scene: contract.scene, renderJob: job.id, engineVersion: this.deps.version,
          timeSeconds: Number.isFinite(captured.fps) && captured.fps > 0 ? image.frame / captured.fps : null, width: captured.width, height: captured.height,
          settings: JSON.stringify({ height: HEIGHT }), camera: JSON.stringify(captured.camera.find(camera => camera.frame === image.frame)?.matrix ?? null) };
      });
      const same = approved && jsonHash(approved.facts.frames) === jsonHash(facts.frames)
        && jsonHash(approved.facts.fullFrameHashes) === jsonHash(fullFrameHashes)
        && JSON.stringify(previewEvidence(approved.evidence).map(row => [row.frame, row.content_hash])) === JSON.stringify([...records].sort((a, b) => a.frame! - b.frame!).map(row => [row.frame, row.contentHash]));
      // Re-evaluate provenance on the current revision, even with identical pictures and tracks.
      const provenance = same ? judgeShot({ intent: intentOf(production), shot: contract, frames: { ...facts.frames, images }, review: null, sourceRevision: production.sourceRevision,
        evidence: Object.fromEntries(records.map(row => [row.frame, row.id])), fullFrameHashes, knownPictures, createdAt: new Date().toISOString() }).find(gate => gate.gate === "G2") : null;
      this.store.commitRender(job.id, production.sourceRevision, facts, records, provenance?.status === "PASS" && approved ? { job: approved.job.id, revision: shot.sourceRevision } : undefined);
      this.changed(id);
      return { shots: [this.store.shot(id, shot.id)], images: toolImages(images), samples: plan };
    } catch (error) {
      this.store.finishJob(job.id, "failed", message(error));
      this.changed(id);
      checkSignal(signal);
      throw error;
    }
  }

  private async reviewShot(production: ProductionRow, shot: ShotRow, signal: AbortSignal): Promise<ToolResult<"shot">> {
    const id = production.id;
    const render = this.store.latestRender(id, shot.id);
    if (!render || shot.sourceRevision !== production.sourceRevision) throw new DapiError("invalid-input", "Render the current shot revision before reviewing it");
    const images = this.images(render);
    const previous = this.store.reviewStatus(id, shot.id);
    if (previous?.render_job === render.job.id) return { shots: [shot], images: toolImages(images), gates: previous.results, samples: render.facts.plan };
    if (shot.state !== "VISUAL_REVIEW" && shot.state !== "MOTION_REVIEW") throw new DapiError("invalid-input", "The shot is not ready for review");
    const contract = contractOf(shot);
    const intent = intentOf(production);
    const refs = await this.references(production.project, [...intent.references, ...contract.references]);
    await this.assertRevision(production, signal);
    const job = this.store.startJob(id, shot.id, "review", shot.state);
    this.changed(id);
    try {
      const request = { intent, shot: contract, requirements: requirementsFor(intent, contract), images: [...images.map(image => ({ ...image, label: `frame ${image.frame}`, kind: "render" as const })), ...refs.pictures],
        measurements: `Selected frames: ${render.facts.plan.map(sample => `${sample.frame} (${sample.why})`).join(", ")}. Motion between these images is not visual evidence.` };
      const outcome = await this.review(request, signal);
      await this.assertRevision(production, signal);
      const evidence = Object.fromEntries(previewEvidence(render.evidence).map(row => [row.frame, row.id]));
      const gates = judgeShot({ intent, shot: contract, frames: { ...render.facts.frames, images }, review: outcome, sourceRevision: production.sourceRevision, evidence,
        fullFrameHashes: render.facts.fullFrameHashes, knownPictures: render.facts.knownPictures, createdAt: new Date().toISOString() });
      const status = this.store.retryStatus(id, shot.id);
      const defects = gates.flatMap(gate => gate.defects);
      const hold = shotState(gates) === "REVISION"
        ? stuck([...status.attempts, { sourceRevision: production.sourceRevision, defects }], status.budget - status.spent + status.attempts.length) : null;
      const checkpoint = shotState(gates) === "APPROVED" ? await this.snapshot(production) : undefined;
      await this.assertRevision(production, signal);
      const reviewer = outcome.status === "reviewed" ? `${outcome.reviewer.id}/${outcome.reviewer.model}` : null;
      this.store.recordResults(id, shot.id, job.id, render.job.id, gates, outcome.status === "reviewed" ? outcome.usage : {}, hold, checkpoint, reviewer);
      this.changed(id);
      return { shots: [this.store.shot(id, shot.id)], images: toolImages(images), gates, review: outcome, samples: render.facts.plan };
    } catch (error) {
      this.store.finishJob(job.id, "failed", message(error));
      this.changed(id);
      checkSignal(signal);
      throw error;
    }
  }

  private async review(request: ReviewRequest, signal: AbortSignal): Promise<ReviewOutcome> {
    const outcome = await this.deps.reviewer.review(request, signal);
    checkSignal(signal);
    if (outcome.status === "failed") return outcome;
    const parsed = ReviewAnswer.safeParse(outcome.answer);
    const expected = new Set(request.requirements.map(item => item.id));
    const samples = new Set(request.images.filter(item => item.kind === "render").map(item => item.frame));
    if (!parsed.success || parsed.data.verdicts.some(verdict => !expected.delete(verdict.requirementId) || (verdict.frame !== null && !samples.has(verdict.frame))) || expected.size) {
      return { status: "failed", reason: "malformed", message: "Reviewer verdicts do not match this request and its samples" };
    }
    return { ...outcome, answer: parsed.data };
  }
}

export const unavailableReviewer: VisualReviewer = {
  review: async () => ({ status: "failed", reason: "unavailable", message: "Visual reviewer is unavailable" }),
};
