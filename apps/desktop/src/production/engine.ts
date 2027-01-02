/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, resolve } from "node:path";
import { CreativeIntent, DapiError, ReviewAnswer, ShotContract } from "@orbital/dapi";
import { badness, judgeContinuity, judgeFinal, judgeShot, mandatoryFrames, planFrames, requirementsFor, shotState, stuck } from "./judge";
import { assetPath, fileHash, insideProject, sourceRevision } from "./source";

import type { GateResult, PictureDifference, ProductionCompareRequest, ProductionCompareResult, ProductionFramesRequest, ProductionFramesResult, ProductionVideoFramesRequest, ProductionVideoFramesResult, ProductionView, Reference, Requirement, ReviewImage, ReviewOutcome, ReviewRequest, ShotView, ToolResult, Usage, VisualReviewer } from "@orbital/dapi";
import type { ProductionApi } from "./api";
import type { EvidenceRecord, NewEvidence, ProductionRow, ProductionStore, RenderFacts, ShotRow, StoredRender } from "./store";

export type ProductionImage = { frame: number; png: Uint8Array };
export type ProductionEngineDeps = {
  frames(req: ProductionFramesRequest, projectDir: string, signal: AbortSignal): Promise<ProductionFramesResult>;
  videoFrames(req: ProductionVideoFramesRequest, projectDir: string, signal: AbortSignal): Promise<ProductionVideoFramesResult>;
  compare(req: ProductionCompareRequest, projectDir: string, signal: AbortSignal): Promise<ProductionCompareResult>;
  reviewer: VisualReviewer;
  confirm(message: string, detail: string): Promise<boolean>;
  decodeImage?(png: Uint8Array): { width: number; height: number; pixels: Uint8Array } | null;
  changed?(projectDir: string): void;
  /** Writes what a compile would add to the source, so that a render does not change the revision it is recorded under. */
  prepare?(projectDir: string): Promise<void>;
  version: string;
};
type ProductionArgs = { operation: string; dir: string; productionId?: string; intent?: CreativeIntent; shots?: ShotContract[]; path?: string };
type ShotArgs = { operation: string; dir: string; productionId?: string; shotId?: string };

const HEIGHT = 720;
const COMPARE_HEIGHT = 360;
/** A plan is refused above this: every mandatory frame is rendered and sent to the reviewer. */
const MAX_PICTURES = 60;
// Bounds on looking for re-encoded copies of known pictures among full-frame images.
const MAX_COPY_ASSETS = 32;
const MAX_COPY_CANDIDATES = 100;
const MAX_COPY_BYTES = 32 * 1024 * 1024;
const REVIEW_REPEATS = 3;
const TEXT_SOURCE = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|css|scss|html|mdx?|svg|txt|toml|glsl|wgsl)$/i;
const sha256 = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const jsonHash = (value: unknown) => sha256(JSON.stringify(value));
const intentOf = (production: ProductionRow): CreativeIntent => JSON.parse(production.intent) as CreativeIntent;
const contractOf = (shot: ShotRow): ShotContract => JSON.parse(shot.contract) as ShotContract;
const previewEvidence = (rows: EvidenceRecord[]) => rows.filter(row => row.kind === "preview-frame");
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const toolImages = (images: ProductionImage[]) => images.map(({ frame, png }) => ({ timecode: `${frame}f`, png }));
/** A person settles the continuity no reviewer could; what was measured on the file has to pass. */
const personMayApprove = (gate: GateResult) => passed(gate) || (gate.gate === "G6" && gate.status === "NEEDS_HUMAN_REVIEW");
const passed = (gate: GateResult) => gate.status === "PASS" || (gate.status === "NOT_APPLICABLE" && !!gate.reason?.trim());

// Author-written text goes into native dialogs on one short line, so it cannot pose as the app's own words.
const line = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);
const listed = (lines: string[]) => [...lines.slice(0, 30), ...(lines.length > 30 ? [`and ${lines.length - 30} more`] : [])].join("\n");
const projectLine = (production: ProductionRow) => `Project: ${line(basename(production.project))}`;
const shotLine = (shot: ShotContract) => `Shot ${shot.id}: ${line(shot.purpose)}`;
const gateLines = (gates: GateResult[]) => {
  const open = gates.filter(gate => !passed(gate));
  return open.length ? listed(open.map(gate => `${gate.gate} ${gate.status}: ${line(gate.reason ?? "no reason recorded")}`)) : "Every gate passed.";
};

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
    try { this.deps.changed?.(this.store.production(id).project); }
    catch (error) { console.warn("[production] Could not announce a committed change", error); }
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
          job: render.job.id, sourceRevision: records[0]?.source_revision ?? shot.sourceRevision, createdAt: records[0]?.created_at ?? render.job.startedAt,
          width: render.facts.frames.width, height: render.facts.frames.height,
          pictures: records.map(row => ({ evidenceId: row.id, frame: row.frame, timeSeconds: row.time_seconds, why: render.facts.plan.find(item => item.frame === row.frame)?.why ?? null })),
        } : null,
        review: review ? { gates: review.results, reviewer: review.reviewer, hold: review.reason, createdAt: review.created_at } : null,
        decisions: { approve: canDecide, reject: canDecide, grantRetries: production.state === "SHOTS" && shot.state === "BLOCKED" && !!this.store.retryHold(id, shot.id) },
      };
    });
    const running = this.store.running(id);
    const waiting = (job: NonNullable<typeof running>) => ({ kind: job.kind, shot: job.shotId, startedAt: job.startedAt });
    const final = this.store.finalReview(id);
    const gates = final?.gates ?? [];
    const decisions = { approvePlan: production.state === "PLAN_REVIEW", approveFinal: production.state === "FINAL_REVIEW" && !!final?.evidenceId && gates.length === 3 && gates.every(personMayApprove) };
    const missing = shots.filter(shot => shot.state !== "APPROVED").map(shot => `${shot.id}: ${shot.state}`);
    if (production.state === "BRIEF" || decisions.approvePlan) missing.unshift("Approve a production plan");
    else if (production.state !== "APPROVED" && !shots.some(shot => shot.state !== "APPROVED")) {
      missing.push(...gates.filter(gate => !passed(gate)).map(gate => `${gate.gate}: ${gate.reason ?? gate.status}`));
      if (decisions.approveFinal) missing.push("Approve the verified export");
      else if (!missing.length) missing.push("Finalize the export");
    }
    const value: Omit<ProductionView, "stateHash"> = { id, state: production.state, intent: intentOf(production), sourceRevision: production.sourceRevision,
      shots, gates, final: final?.evidenceId ? { evidenceId: final.evidenceId, createdAt: this.store.evidence(final.evidenceId).created_at } : null, running: running ? waiting(running) : null, interrupted: this.store.interrupted(id).map(waiting),
      checkpoints: this.store.checkpoints(id), history: this.store.history(id), usage: this.store.usage(id), decisions, missing };
    return { ...value, stateHash: jsonHash({ value, contractHash: production.contractHash, references: production.references, finalJob: final?.job }) };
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

  private shotDetail(id: string, shotId: string, what: string): string {
    const review = this.store.reviewStatus(id, shotId);
    return [projectLine(this.store.production(id)), shotLine(contractOf(this.store.shot(id, shotId))),
      review ? gateLines(review.results) : "No review of the current plan yet.",
      review?.reason && review.reason !== "measurement" ? `Held: ${line(review.reason)}` : "", what].filter(Boolean).join("\n");
  }

  async approvePlan(dir: string, stateHash: string, productionId?: string) {
    const { id } = await this.production(dir, productionId);
    return this.serial(id, new AbortController().signal, async signal => {
      const contracts = this.store.shots(id).map(contractOf);
      const intent = intentOf(this.store.production(id));
      const requirements = intent.mandatory.length + intent.prohibitions.length + contracts.reduce((sum, shot) => sum + shot.requirements.length + shot.forbidden.length, 0);
      const deviations = contracts.flatMap(shot => shot.allowedDeviations.map(text => `Allowed deviation in ${shot.id}: ${line(text)}`));
      await this.confirmState(id, stateHash, "Approve production plan?", [projectLine(this.store.production(id)),
        `${contracts.length} shots, ${requirements} requirements, ${contracts.reduce((sum, shot) => sum + shot.checks.length, 0)} checks.`,
        listed(contracts.map(shotLine)), listed(deviations), "This approves the current intent and shot contracts for rendering."].filter(Boolean).join("\n"));
      checkSignal(signal);
      this.store.approvePlan(id, stateHash);
      this.changed(id);
      return this.currentView(id);
    });
  }

  async approveShot(dir: string, shotId: string, stateHash: string, approve: boolean, productionId?: string) {
    const { id } = await this.production(dir, productionId);
    return this.serial(id, new AbortController().signal, async signal => {
      const production = await this.confirmState(id, stateHash, approve ? "Approve shot?" : "Reject shot?",
        this.shotDetail(id, shotId, "This records your decision for the shown revision and gate results."));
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
      await this.confirmState(id, stateHash, "Grant more retries?", this.shotDetail(id, shotId, "This adds five attempts for the blocked shot."));
      checkSignal(signal);
      this.store.grantRetries(id, shotId, stateHash);
      this.changed(id);
      return this.currentView(id);
    });
  }

  async approveFinal(dir: string, stateHash: string, productionId?: string): Promise<ProductionView> {
    const { id } = await this.production(dir, productionId);
    return this.serial(id, new AbortController().signal, async signal => {
      const current = this.currentView(id);
      const final = this.store.finalReview(id);
      if (!current.decisions.approveFinal || !final?.evidenceId) throw new DapiError("invalid-input", "No verified final export is waiting for approval");
      const evidence = this.store.evidence(final.evidenceId);
      const unsettled = current.gates.some(gate => !passed(gate)) ? "No reviewer settled continuity between shots: approving says you checked it yourself." : "";
      const production = await this.confirmState(id, stateHash, "Approve final export?", [projectLine(this.store.production(id)),
        listed(current.shots.map(shot => shotLine(shot.contract))), gateLines(current.gates), unsettled,
        `The stored export ${evidence.content_hash} is the file that was checked and will be approved.`].filter(Boolean).join("\n"));
      await this.checkArtifact(evidence);
      await this.assertRevision(production, signal);
      if (this.currentView(id).stateHash !== stateHash) throw new DapiError("busy", "The final review changed while awaiting confirmation");
      this.store.approveFinal(id, stateHash, evidence.id);
      this.changed(id);
      return this.currentView(id);
    });
  }

  async restoreCheckpoint(dir: string, checkpointId: string, stateHash: string, productionId?: string): Promise<ProductionView> {
    const { id } = await this.production(dir, productionId);
    return this.serial(id, new AbortController().signal, async signal => {
      const files = this.store.checkpointFiles(checkpointId, id);
      const shotId = this.store.checkpoints(id).find(item => item.id === checkpointId)?.shot;
      const about = "Current text sources will be saved first. Files not in this checkpoint stay in your project.";
      const production = await this.confirmState(id, stateHash, "Restore checkpoint?", shotId && this.store.shots(id).some(shot => shot.id === shotId)
        ? this.shotDetail(id, shotId, about) : [projectLine(this.store.production(id)), about].join("\n"));
      if (production.state === "CANCELLED") throw new DapiError("invalid-input", "This production is canceled");
      const before = await this.snapshot(production);
      const writes = await Promise.all(Object.entries(files).map(async ([name, data]) => ({ path: await this.checkpointPath(production.project, name), data })));
      await this.assertRevision(production, signal);
      this.store.checkpoint(id, null, production.sourceRevision, before);
      this.changed(id);
      for (const { path, data } of writes) {
        checkSignal(signal);
        await this.checkpointPath(production.project, path.slice(production.project.length + 1));
        await mkdir(dirname(path), { recursive: true });
        const temp = `${path}.${randomUUID()}.tmp`;
        try {
          await writeFile(temp, Buffer.from(data, "base64"), { flag: "wx" });
          await rename(temp, path);
        } finally {
          await rm(temp, { force: true });
        }
      }
      const extra = (await sourceRevision(production.project)).files.filter(name => !Object.hasOwn(files, name) && TEXT_SOURCE.test(extname(name)));
      this.store.recordRestore(id, checkpointId, extra);
      await this.fresh(id);
      this.changed(id);
      return this.currentView(id);
    });
  }

  private async checkpointPath(root: string, name: string): Promise<string> {
    const path = resolve(root, name);
    if (isAbsolute(name) || !insideProject(root, path) || !TEXT_SOURCE.test(extname(name))) throw new DapiError("invalid-input", "Checkpoint path is outside project text sources");
    for (let current = path; current !== root; current = dirname(current)) {
      try {
        const info = await lstat(current);
        if (info.isSymbolicLink() || (current === path ? !info.isFile() : !info.isDirectory())) throw new DapiError("invalid-input", "Checkpoint path traverses a link or the wrong file type");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return path;
  }

  async readEvidence(dir: string, evidenceId: string): Promise<Uint8Array> {
    const evidence = this.store.evidence(evidenceId);
    await this.production(dir, evidence.production_id);
    return this.artifactBytes(evidence);
  }

  private artifactBytes(evidence: EvidenceRecord): Uint8Array {
    if (!evidence.render_job) throw new DapiError("not-found", "Evidence has no completed job");
    const job = this.store.job(evidence.render_job);
    if (job.state !== "succeeded" || job.productionId !== evidence.production_id || job.shotId !== evidence.shot_id) throw new DapiError("not-found", "Evidence has no matching completed job");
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
      await this.deps.prepare?.(this.store.production(id).project);
      await this.fresh(id);
      checkSignal(stop);
      switch (args.operation) {
        case "plan": {
          const contracts = args.shots?.map(contract => ShotContract.parse(contract));
          if (!contracts?.length || new Set(contracts.map(contract => contract.id)).size !== contracts.length) throw new DapiError("invalid-input", "Plan requires uniquely named shots");
          const production = this.store.production(id);
          const { delivery } = intentOf(production);
          const total = contracts.reduce((sum, contract) => sum + contract.end - contract.start, 0);
          if (delivery.durationSeconds !== undefined && Math.abs(delivery.durationSeconds * delivery.fps - total) > 1 + 1e-6) {
            throw new DapiError("invalid-input", `The shots add up to ${total} frames (${total / delivery.fps} s at ${delivery.fps} fps) but delivery.durationSeconds is ${delivery.durationSeconds}`);
          }
          for (const contract of contracts) {
            const pictures = mandatoryFrames(contract).size;
            if (pictures > MAX_PICTURES) throw new DapiError("invalid-input", `Shot ${contract.id} needs ${pictures} pictures (start, end, keyframes and check ends); at most ${MAX_PICTURES}. Split the shot or use fewer frames`);
          }
          const { hashes } = await this.references(production.project, [...intentOf(production).references, ...contracts.flatMap(contract => contract.references)]);
          await this.assertRevision(production, stop);
          this.store.plan(id, contracts, hashes);
          this.changed(id);
          return { ...this.currentView(id), waitingForApproval: true };
        }
        case "resume": return this.resume(this.store.production(id), stop);
        case "finalize": return this.finalize(this.store.production(id), args.path, stop);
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
      return { shots: [{ id: shot.id, state: shot.state, contract: contractOf(shot), defects, frames: [...new Set(defects.flatMap(item => item.frame === null ? [] : [item.frame]))], nodes: [...new Set(defects.flatMap(item => item.nodes))], reason: review?.reason ?? null }] };
    }
    return this.serial(id, signal, async stop => {
      await this.deps.prepare?.(this.store.production(id).project);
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
      if (!/\.png$/i.test(canonical)) throw new DapiError("invalid-input", `Reference ${item.path} must be a PNG for visual review`);
      const png = await readFile(canonical);
      if (!png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw new DapiError("invalid-input", `Reference ${item.path} is not a PNG`);
      hashes[item.path] = sha256(png);
      pictures.push({ kind: "reference", label: `${item.kind}: ${item.path}`, png });
    }
    return { hashes, pictures };
  }

  /** The shot's references, refused unless each is byte for byte what it was when the plan was submitted. */
  private async pinned(production: ProductionRow, contract: ShotContract) {
    const items = [...intentOf(production).references, ...contract.references];
    const changed = (path: string) => new DapiError("invalid-input", `Reference ${path} differs from the file the plan was submitted with; restore it or submit the plan again`);
    const found: Awaited<ReturnType<ProductionEngine["references"]>> = { hashes: Object.create(null), pictures: [] };
    for (const item of items) {
      const read = await this.references(production.project, [item]).catch(() => { throw changed(item.path); });
      if (read.hashes[item.path] !== production.references[item.path]) throw changed(item.path);
      Object.assign(found.hashes, read.hashes);
      found.pictures.push(...read.pictures);
    }
    return found;
  }

  private bitmap(png: Uint8Array): Bitmap | null {
    try { return this.deps.decodeImage?.(png) ?? null; }
    catch { return null; }
  }

  /** The full-frame assets showing a reference's or an earlier render's pixels in other bytes: resized or re-encoded copies. */
  private async copies(production: ProductionRow, shotId: string, images: ProductionFramesResult["fullFrameImages"], hashes: Record<string, string>, references: ReviewImage[]): Promise<string[]> {
    const assets: { name: string; bitmap: Bitmap }[] = [];
    const topmostFirst = [...images].sort((a, b) => Number(b.topmost) - Number(a.topmost));
    for (const name of new Set(topmostFirst.map(image => image.assetPath))) {
      const path = assetPath(production.project, name);
      if (!hashes[name] || !path || assets.length >= MAX_COPY_ASSETS || (await stat(path)).size > MAX_COPY_BYTES) continue;
      const bitmap = this.bitmap(await readFile(path));
      if (bitmap) assets.push({ name, bitmap });
    }
    if (!assets.length) return [];
    const drawn = new Map<string, Set<string>>();
    const drawnBy = (job: string) => drawn.get(job) ?? drawn.set(job, new Set(Object.values(this.store.renderFacts(job)?.fullFrameHashes ?? {}))).get(job)!;
    const earlier = this.store.evidenceForShot(production.id, shotId).filter(row => row.kind === "preview-frame").slice(-MAX_COPY_CANDIDATES);
    const candidates = [
      ...references.map(picture => ({ job: null as string | null, read: () => picture.png })),
      ...earlier.map(row => ({ job: row.render_job, read: () => this.artifactBytes(row) })),
    ];
    const found = new Set<string>();
    for (const { job, read } of candidates) {
      if (found.size === assets.length) break;
      // A render that already drew this very file looks like it because of it, not the other way round.
      const open = assets.filter(asset => !found.has(asset.name) && !(job && drawnBy(job).has(hashes[asset.name]!)));
      if (!open.length) continue;
      const known = this.bitmap(read());
      if (known) for (const asset of open) if (badness(pixelDifference(known, asset.bitmap)) <= 1) found.add(asset.name);
    }
    return [...found];
  }

  private async renderShot(production: ProductionRow, shot: ShotRow, signal: AbortSignal): Promise<ToolResult<"shot">> {
    const id = production.id;
    const latest = this.store.latestRender(id, shot.id);
    if (shot.state === "BLOCKED" && (shot.sourceRevision === production.sourceRevision || this.store.retryHold(id, shot.id))) throw new DapiError("invalid-input", "Shot is blocked; correct its source or ask a person to grant retries");
    const contract = contractOf(shot);
    await this.pinned(production, contract);
    if (latest && shot.sourceRevision === production.sourceRevision && shot.state !== "STALE") {
      if (shot.state === "REVISION") throw new DapiError("invalid-input", "Change the source before rendering another revision");
      return { shots: [shot], images: toolImages(this.images(latest)), samples: latest.facts.plan };
    }
    checkSignal(signal);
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
      const nextPlan = planFrames(contract, measured.tracks, defects);
      let plan = approved?.facts.plan ?? nextPlan;
      let captured = await this.deps.frames({ ...request, frames: plan.map(item => item.frame), track: null }, production.project, signal);
      if (approved && !this.samePreview(approved, measured.tracks, captured) && JSON.stringify(plan.map(item => item.frame)) !== JSON.stringify(nextPlan.map(item => item.frame))) {
        await this.assertRevision(production, signal);
        plan = nextPlan;
        captured = await this.deps.frames({ ...request, frames: plan.map(item => item.frame), track: null }, production.project, signal);
      }
      const { images: captures, ...observations } = captured;
      const remoteSources = [...new Set([...measured.remoteSources, ...observations.remoteSources])];
      const observationsForRender = { ...observations, tracks: measured.tracks, frameHashes: measured.frameHashes, remoteSources, issues: [...new Map([...measured.issues, ...observations.issues].map(issue => [JSON.stringify(issue), issue])).values()] };
      const knownPictures = Object.fromEntries(this.store.evidenceForProject(production.project).map(row => [row.id, row.content_hash]));
      const references = await this.pinned(production, contract);
      Object.assign(knownPictures, references.hashes);
      const fullFrameHashes: Record<string, string> = Object.create(null);
      for (const image of captured.fullFrameImages) {
        if (Object.hasOwn(fullFrameHashes, image.assetPath)) continue;
        const path = assetPath(production.project, image.assetPath);
        if (path) fullFrameHashes[image.assetPath] = await fileHash(path);
      }
      for (const name of await this.copies(production, shot.id, captured.fullFrameImages, fullFrameHashes, references.pictures)) knownPictures[`copy:${name}`] = fullFrameHashes[name]!;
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
      // Pictures are samples: only the hash of every frame shows that nothing between them changed.
      const before = new Map(approved?.facts.frames.frameHashes?.map(item => [item.frame, item.hash]));
      const after = new Map(measured.frameHashes.map(item => [item.frame, item.hash]));
      let unchanged = true;
      for (let frame = contract.start; frame < contract.end; frame++) unchanged &&= !!before.get(frame) && before.get(frame) === after.get(frame);
      const same = approved && unchanged && jsonHash(approved.facts.frames) === jsonHash(facts.frames)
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

  private samePreview(approved: StoredRender, tracks: ProductionFramesResult["tracks"], captured: ProductionFramesResult): boolean {
    if (jsonHash(approved.facts.frames.tracks) !== jsonHash(tracks)) return false;
    const samples = previewEvidence(approved.evidence);
    const images = captured.images.filter(image => image.pass === undefined);
    return samples.length === images.length && samples.every(row => images.some(image => image.frame === row.frame && sha256(image.png) === row.content_hash));
  }

  private async reviewShot(production: ProductionRow, shot: ShotRow, signal: AbortSignal): Promise<ToolResult<"shot">> {
    const id = production.id;
    const refs = await this.pinned(production, contractOf(shot));
    const render = this.store.latestRender(id, shot.id);
    if (!render || shot.sourceRevision !== production.sourceRevision) throw new DapiError("invalid-input", "Render the current shot revision before reviewing it");
    const images = this.images(render);
    const previous = this.store.reviewStatus(id, shot.id);
    const repeat = previous?.render_job === render.job.id && !!previous.retryable && shot.state === "NEEDS_HUMAN_REVIEW" && this.store.reviewFailures(render.job.id) <= REVIEW_REPEATS;
    if (previous?.render_job === render.job.id && !repeat) return { shots: [shot], images: toolImages(images), gates: previous.results, samples: render.facts.plan };
    if (!repeat && shot.state !== "VISUAL_REVIEW" && shot.state !== "MOTION_REVIEW") throw new DapiError("invalid-input", "The shot is not ready for review");
    const contract = contractOf(shot);
    const intent = intentOf(production);
    await this.assertRevision(production, signal);
    const job = this.store.startJob(id, shot.id, "review", shot.state);
    this.changed(id);
    try {
      const request = { intent, shot: contract, requirements: requirementsFor(intent, contract), images: [...images.map(image => ({ ...image, label: `frame ${image.frame}`, kind: "render" as const })), ...refs.pictures],
        measurements: `Selected frames: ${render.facts.plan.map(sample => `${sample.frame} (${sample.why})`).join(", ")}. Motion between these images is not visual evidence.` };
      const outcome = await this.review(request, signal, usage => this.store.recordReviewUsage(job.id, id, usage));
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
      const retryable = outcome.status === "failed" && outcome.reason !== "no-vision" ? outcome.reason : null;
      this.store.recordResults(id, shot.id, job.id, render.job.id, gates, hold, checkpoint, reviewer, retryable);
      this.changed(id);
      return { shots: [this.store.shot(id, shot.id)], images: toolImages(images), gates, review: outcome, samples: render.facts.plan };
    } catch (error) {
      this.store.finishJob(job.id, "failed", message(error));
      this.changed(id);
      checkSignal(signal);
      throw error;
    }
  }

  private async review(request: ReviewRequest, signal: AbortSignal, received: (usage: Usage) => void): Promise<ReviewOutcome> {
    const outcome = await this.deps.reviewer.review(request, signal);
    received(outcome.usage ?? {});
    checkSignal(signal);
    if (outcome.status === "failed") return outcome;
    const parsed = ReviewAnswer.safeParse(outcome.answer);
    const expected = new Set(request.requirements.map(item => item.id));
    const samples = new Set(request.images.filter(item => item.kind === "render").map(item => item.frame));
    if (!parsed.success || parsed.data.verdicts.some(verdict => !expected.delete(verdict.requirementId) || (verdict.frame !== null && !samples.has(verdict.frame))) || expected.size) {
      return { status: "failed", reason: "malformed", message: "Reviewer verdicts do not match this request and its samples", usage: outcome.usage };
    }
    return { ...outcome, answer: parsed.data };
  }

  private async resume(production: ProductionRow, signal: AbortSignal): Promise<ToolResult<"production">> {
    const resumed: string[] = [];
    for (const job of this.store.interrupted(production.id)) {
      const current = await this.fresh(production.id);
      checkSignal(signal);
      if (job.kind === "finalize" && job.path && current.state !== "CANCELLED") {
        await this.finalize(current, job.path, signal);
      } else if (job.shotId && current.state === "SHOTS") {
        const shot = this.store.shot(current.id, job.shotId);
        if (shot.state === "BLOCKED" || shot.state === "APPROVED") continue;
        if (job.kind === "render") await this.renderShot(current, shot, signal);
        else if (job.kind === "review" && shot.sourceRevision === current.sourceRevision) await this.reviewShot(current, shot, signal);
        else continue;
      } else continue;
      if (this.store.job(job.id).state !== "interrupted") resumed.push(job.id);
    }
    return { ...this.currentView(production.id), resumed };
  }

  private async checkArtifact(evidence: EvidenceRecord): Promise<void> {
    this.store.checkArtifactPath(evidence.artifact, evidence.content_hash);
    const info = await lstat(evidence.artifact);
    if (!info.isFile() || await fileHash(evidence.artifact, true) !== evidence.content_hash) throw new DapiError("invalid-input", "Artifact hash mismatch");
  }

  private async continuity(jobId: string, production: ProductionRow, shots: { contract: ShotContract; images: ProductionImage[]; offset: number }[], signal: AbortSignal) {
    const intents = new Map<string, { shot: string; state: string; change?: string }[]>();
    for (const { contract } of shots) for (const key of contract.continuity) {
      const list = intents.get(key.key) ?? [];
      list.push({ shot: contract.id, state: key.state, change: key.change });
      intents.set(key.key, list);
    }
    const shared = [...intents].filter(([, states]) => new Set(states.map(state => state.shot)).size > 1);
    const requirements: Requirement[] = shared.map(([key, states]) => ({ id: `continuity:${key}`, gate: "G4", severity: "major",
      text: `Verify continuity of ${key} across these shots, allowing only the documented changes: ${JSON.stringify(states)}` }));
    const keys = shared.map(([key, states]) => ({ key, shots: [...new Set(states.map(state => state.shot))], change: states.flatMap(state => state.change ?? []).join("; ") || undefined }));
    const stamp = { sourceRevision: production.sourceRevision, createdAt: new Date().toISOString() };
    if (!keys.length) return { gate: judgeContinuity({ keys, requirements, review: null, ...stamp }) };
    const involved = new Set(keys.flatMap(key => key.shots));
    const images: ReviewImage[] = shots.filter(item => involved.has(item.contract.id)).flatMap(({ contract, images, offset }) => {
      const first = images[0]!;
      const last = images.at(-1)!;
      const samples = first === last ? [first] : [first, last];
      return samples.map(image => ({ kind: "render", png: image.png, label: `Approved continuity anchor: ${contract.id}, shot frame ${image.frame}`,
        frame: offset + image.frame - contract.start }));
    });
    // These are approved render pixels, so continuity can use them as evidence.
    const outcome = await this.review({ intent: intentOf(production), shot: shots.find(item => involved.has(item.contract.id))!.contract,
      requirements, images, measurements: "The render images are approved continuity anchors. Frame numbers refer to the final film's shot order." }, signal, usage => this.store.recordReviewUsage(jobId, production.id, usage));
    return { gate: judgeContinuity({ keys, requirements, review: outcome, ...stamp }) };
  }

  private async finalize(production: ProductionRow, path: string | undefined, signal: AbortSignal): Promise<ToolResult<"production">> {
    const id = production.id;
    if (!["SHOTS", "FINAL_REVIEW", "NEEDS_HUMAN_REVIEW", "BLOCKED"].includes(production.state)) throw new DapiError("invalid-input", "No approved plan is ready to finalize");
    if (!path || !isAbsolute(path) || !(await stat(path)).isFile()) throw new DapiError("invalid-input", "Finalize requires an absolute path to a video file");
    const rows = this.store.shots(id);
    if (!rows.length || rows.some(shot => shot.state !== "APPROVED" || shot.sourceRevision !== production.sourceRevision)) throw new DapiError("invalid-input", "Every shot must be approved on the current source revision before finalizing");
    let expectedFrames = 0;
    const shots = rows.map(shot => {
      const render = this.store.latestRender(id, shot.id);
      if (!render || render.job.id !== this.store.approvedJob(id, shot.id)) throw new DapiError("invalid-input", `Shot ${shot.id} has no approved render`);
      const contract = contractOf(shot);
      const offset = expectedFrames;
      expectedFrames += contract.end - contract.start;
      return { contract, offset, images: this.images(render), evidence: previewEvidence(render.evidence).map(row => row.id) };
    });
    const job = this.store.startJob(id, null, "finalize", production.state, path);
    this.changed(id);
    try {
      const continuity = await this.continuity(job.id, production, shots, signal);
      continuity.gate.evidence = shots.flatMap(shot => shot.evidence);
      await this.assertRevision(production, signal);
      if (!personMayApprove(continuity.gate)) {
        this.store.commitFinal(job.id, production.sourceRevision, [continuity.gate], []);
        this.changed(id);
        return this.currentView(id);
      }
      const artifact = await this.store.importArtifact(path, signal);
      this.store.noteImport(job.id, artifact.path);
      const plan = shots.flatMap(({ contract, images, offset }) => images.map(image => ({ shot: contract.id, frame: image.frame, videoFrame: offset + image.frame - contract.start, png: image.png })));
      let video: ProductionVideoFramesResult;
      let decodeError: string | null = null;
      try {
        // The renderer caps decoded picture size, so obtain native dimensions separately from the samples.
        const native = await this.deps.videoFrames({ path: artifact.path, frames: [], height: Number.MAX_SAFE_INTEGER }, production.project, signal);
        const decoded = await this.deps.videoFrames({ path: artifact.path, frames: plan.map(item => item.videoFrame), height: HEIGHT }, production.project, signal);
        video = { ...native, images: decoded.images };
      } catch {
        checkSignal(signal);
        decodeError = "The stored export could not be decoded at every approved frame";
        video = { images: [], width: 0, height: 0, fps: 0, durationSeconds: 0, hasAudio: false };
      }
      const decoded = new Map(video.images.map(image => [image.frame, image.png]));
      let missingDecoder = !this.deps.decodeImage;
      const differences = plan.map(item => {
        const png = decoded.get(item.videoFrame);
        let before: Bitmap | null | undefined, after: Bitmap | null | undefined;
        try {
          before = this.deps.decodeImage?.(item.png);
          after = png ? this.deps.decodeImage?.(png) : null;
        } catch {
          missingDecoder = true;
        }
        if (!before || (png && !after)) missingDecoder = true;
        return { shot: item.shot, frame: item.frame, value: before && after ? pixelDifference(before, after) : null };
      });
      let comparison: ProductionCompareResult | string;
      const film = shots.map(({ contract, offset }) => ({ shot: contract.id, scene: contract.scene, start: contract.start, end: contract.end, offset }));
      try {
        comparison = await this.deps.compare({ path: artifact.path, shots: film, height: COMPARE_HEIGHT }, production.project, signal);
      } catch (error) {
        checkSignal(signal);
        comparison = `The export could not be compared frame by frame: ${message(error)}`;
      }
      const gates = judgeFinal({ intent: intentOf(production), video, differences, shots: film, comparison, expectedFrames, sourceRevision: production.sourceRevision, createdAt: new Date().toISOString() });
      if (decodeError || missingDecoder) {
        gates[0] = { ...gates[0]!, status: "BLOCKED", reason: decodeError ?? "Pixel decoder unavailable for one or more approved frames" };
        if (decodeError) gates[1] = { ...gates[1]!, status: "BLOCKED", reason: decodeError };
      }
      const base = { productionId: id, shotId: null, sourceRevision: production.sourceRevision, contractHash: production.contractHash, scene: "final", renderJob: job.id,
        engineVersion: this.deps.version, width: video.width, height: video.height, settings: JSON.stringify({ fps: video.fps }), camera: null };
      const file: NewEvidence = { ...base, id: randomUUID(), kind: "encoded-file", frame: null, timeSeconds: null, contentHash: artifact.hash, artifact: artifact.path };
      const frames = new Set(plan.map(item => item.videoFrame));
      const records: NewEvidence[] = [file, ...video.images.filter(image => frames.has(image.frame) && image.png.length).map(image => {
        const saved = this.store.artifact(image.png);
        return { ...base, id: randomUUID(), kind: "encoded-frame", frame: image.frame, timeSeconds: Number.isFinite(video.fps) && video.fps > 0 ? image.frame / video.fps : null, contentHash: saved.hash, artifact: saved.path };
      })];
      const ids = records.map(record => record.id);
      for (const gate of gates) gate.evidence = gate.gate === "G8" ? [...ids, ...shots.flatMap(shot => shot.evidence)] : [file.id];
      if (await fileHash(artifact.path, true) !== artifact.hash) throw new DapiError("invalid-input", "Stored export changed during decoding");
      for (const shot of shots) for (const evidenceId of shot.evidence) this.artifactBytes(this.store.evidence(evidenceId));
      await this.assertRevision(production, signal);
      this.store.commitFinal(job.id, production.sourceRevision, [continuity.gate, ...gates], records);
      this.changed(id);
      return this.currentView(id);
    } catch (error) {
      this.store.finishJob(job.id, "failed", message(error));
      this.changed(id);
      checkSignal(signal);
      throw error;
    } finally {
      try { this.store.dropUnusedImports(); }
      catch (error) { console.warn("[production] Could not remove an unused export copy", error); }
    }
  }
}

type Bitmap = NonNullable<ReturnType<NonNullable<ProductionEngineDeps["decodeImage"]>>>;

function pixelDifference(approved: Bitmap, final: Bitmap): PictureDifference | null {
  const valid = ({ width, height, pixels }: Bitmap) => width > 0 && height > 0 && pixels.length === width * height * 4;
  if (!valid(approved) || !valid(final)) return null;
  const { width, height } = approved;
  const areas = Array.from({ length: 16 * 9 }, () => ({ sum: 0, count: 0 }));
  let sum = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const first = (y * width + x) * 4;
    const next = (Math.min(final.height - 1, Math.floor((y + 0.5) * final.height / height)) * final.width
      + Math.min(final.width - 1, Math.floor((x + 0.5) * final.width / width))) * 4;
    let pixel = 0;
    for (let channel = 0; channel < 3; channel++) pixel += Math.abs(approved.pixels[first + channel]! - final.pixels[next + channel]!);
    sum += pixel;
    const area = areas[Math.floor(y * 9 / height) * 16 + Math.floor(x * 16 / width)]!;
    area.sum += pixel;
    area.count++;
  }
  return { mean: sum / (width * height * 3 * 255), area: Math.max(...areas.map(area => area.count ? area.sum / (area.count * 3 * 255) : 0)) };
}

export const unavailableReviewer: VisualReviewer = {
  review: async () => ({ status: "failed", reason: "unavailable", message: "Visual reviewer is unavailable" }),
};
