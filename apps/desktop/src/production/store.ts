/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createReadStream, createWriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DapiError } from "@orbital/dapi";

import { shotState } from "./judge";
import type { Attempt } from "./judge";
import type { GateResult, ProductionFramesResult, ProductionHistoryEntry, ProductionState, ProductionView, ShotContract, ShotState, Usage } from "@orbital/dapi";

export type ProductionRow = {
  id: string;
  project: string;
  state: ProductionState;
  intent: string;
  sourceRevision: string;
  contractHash: string;
  retryBudget: number;
  /** sha256 of each reference file as the plan was submitted, by its path. */
  references: Record<string, string>;
};

export type ShotRow = {
  id: string;
  productionId: string;
  contract: string;
  state: ShotState;
  sourceRevision: string;
  retries: number;
};

export type JobRow = {
  id: string;
  productionId: string;
  shotId: string | null;
  kind: string;
  state: "running" | "interrupted" | "succeeded" | "failed";
  resumeState: string | null;
  error: string | null;
  startedAt: string;
  path: string | null;
};

type SqlProduction = {
  id: string;
  project: string;
  state: ProductionState;
  intent: string;
  source_revision: string;
  contract_hash: string;
  retry_budget: number;
  reference_hashes?: string | null;
};

type SqlShot = {
  id: string;
  production_id: string;
  contract: string;
  state: ShotState;
  source_revision: string;
  retries: number;
};

type SqlJob = {
  id: string;
  production_id: string;
  shot_id: string | null;
  kind: string;
  state: JobRow["state"];
  resume_state: string | null;
  error: string | null;
  created_at: string;
  input_path: string | null;
};

type SqlEvidence = {
  id: string;
  production_id: string;
  shot_id: string | null;
  kind: string;
  source_revision: string;
  contract_hash: string;
  frame: number | null;
  content_hash: string;
  artifact: string;
  scene: string | null;
  render_job: string | null;
  engine_version: string | null;
  time_seconds: number | null;
  width: number | null;
  height: number | null;
  settings: string | null;
  camera: string | null;
  created_at: string;
};

export type NewEvidence = {
  id: string; productionId: string; shotId: string | null; kind: string; sourceRevision: string; contractHash: string;
  frame: number | null; contentHash: string; artifact: string; scene: string; renderJob: string; engineVersion: string;
  timeSeconds: number | null; width: number | null; height: number | null; settings: string; camera: string | null;
};

export type RenderFacts = {
  frames: Omit<ProductionFramesResult, "images">;
  plan: { frame: number; why: string }[];
  fullFrameHashes: Record<string, string>;
  knownPictures: Record<string, string>;
};

export type StoredRender = { job: JobRow; facts: RenderFacts; evidence: EvidenceRecord[] };

type StoredReview = { id: string; render_job: string; source_revision: string; gates: string; state: ShotState; reason: string | null; created_at: string; reviewer: string | null; retryable: string | null };
type FinalReview = { job: string; revision: string; contractHash: string; gates: GateResult[]; evidenceId: string | null };

const SHOT_GATES = new Set(["G0", "G1", "G2", "G3", "G4", "G5", "G7"]);
const passes = (gate: GateResult) => (gate.status === "PASS" || (gate.status === "NOT_APPLICABLE" && !!gate.reason?.trim()))
  && gate.defects.every(defect => defect.severity === "minor");

const productionTransitions: Record<ProductionState, readonly ProductionState[]> = {
  BRIEF: ["PLAN_REVIEW", "CANCELLED"],
  PLAN_REVIEW: ["CANCELLED"],
  SHOTS: ["CONTINUITY_REVIEW", "CANCELLED"],
  CONTINUITY_REVIEW: ["FINAL_RENDER", "BLOCKED", "NEEDS_HUMAN_REVIEW", "SHOTS", "CANCELLED"],
  FINAL_RENDER: ["FINAL_REVIEW", "BLOCKED", "SHOTS", "CANCELLED"],
  FINAL_REVIEW: ["SHOTS", "CANCELLED"],
  BLOCKED: ["SHOTS", "CANCELLED"],
  NEEDS_HUMAN_REVIEW: ["SHOTS", "CANCELLED"],
  APPROVED: [],
  CANCELLED: [],
};

const transitions: Record<ShotState, readonly ShotState[]> = {
  PLANNED: ["BLOCKING", "PREVIEW_RENDER", "CANCELLED", "STALE"],
  BLOCKING: ["PREVIEW_RENDER", "BLOCKED", "CANCELLED"],
  PREVIEW_RENDER: ["VISUAL_REVIEW", "BLOCKED", "CANCELLED"],
  VISUAL_REVIEW: ["PREVIEW_RENDER", "MOTION_REVIEW", "APPROVED", "REVISION", "NEEDS_HUMAN_REVIEW", "BLOCKED", "CANCELLED"],
  MOTION_REVIEW: ["PREVIEW_RENDER", "APPROVED", "REVISION", "NEEDS_HUMAN_REVIEW", "BLOCKED", "CANCELLED"],
  REVISION: ["PREVIEW_RENDER", "BLOCKED", "CANCELLED"],
  APPROVED: ["STALE"],
  STALE: ["PREVIEW_RENDER", "APPROVED", "BLOCKED", "CANCELLED"],
  BLOCKED: ["PREVIEW_RENDER", "REVISION", "CANCELLED"],
  NEEDS_HUMAN_REVIEW: ["PREVIEW_RENDER", "APPROVED", "REVISION", "BLOCKED", "CANCELLED"],
  CANCELLED: [],
};

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function factsJson(facts: unknown): string {
  return JSON.stringify(facts, (_key, value: unknown) => {
    // JSON would silently convert NaN to null, bypassing some numeric checks.
    if (typeof value === "number" && !Number.isFinite(value)) throw new DapiError("invalid-input", "Renderer reported a non-finite measurement");
    return value;
  });
}

function productionRow(row: SqlProduction): ProductionRow {
  return {
    id: row.id,
    project: row.project,
    state: row.state,
    intent: row.intent,
    sourceRevision: row.source_revision,
    contractHash: row.contract_hash,
    retryBudget: row.retry_budget,
    references: JSON.parse(row.reference_hashes ?? "{}") as Record<string, string>,
  };
}

function shotRow(row: SqlShot): ShotRow {
  return {
    id: row.id,
    productionId: row.production_id,
    contract: row.contract,
    state: row.state,
    sourceRevision: row.source_revision,
    retries: row.retries,
  };
}

function jobRow(row: SqlJob): JobRow {
  return {
    id: row.id,
    productionId: row.production_id,
    shotId: row.shot_id,
    kind: row.kind,
    state: row.state,
    resumeState: row.resume_state,
    error: row.error,
    startedAt: row.created_at,
    path: row.input_path,
  };
}

export class ProductionStore {
  private db: DatabaseSync | null = null;
  private readonly file: string;
  private readonly artifactDir: string;

  constructor(file: string, artifactDir = dirname(file)) {
    this.file = file;
    this.artifactDir = artifactDir;
  }

  private open(): DatabaseSync {
    if (this.db) return this.db;
    mkdirSync(dirname(this.file), { recursive: true });
    mkdirSync(this.artifactDir, { recursive: true });
    const db = new DatabaseSync(this.file);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS productions (
        id TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        state TEXT NOT NULL,
        intent TEXT NOT NULL,
        source_revision TEXT NOT NULL,
        contract_hash TEXT NOT NULL,
        retry_budget INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shots (
        production_id TEXT NOT NULL,
        id TEXT NOT NULL,
        contract TEXT NOT NULL,
        state TEXT NOT NULL,
        source_revision TEXT NOT NULL,
        retries INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (production_id, id)
      );
      CREATE TABLE IF NOT EXISTS contract_versions (
        id TEXT PRIMARY KEY,
        production_id TEXT NOT NULL,
        shot_id TEXT,
        hash TEXT NOT NULL,
        contract TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS evidence (
        id TEXT PRIMARY KEY,
        production_id TEXT NOT NULL,
        shot_id TEXT,
        kind TEXT NOT NULL,
        source_revision TEXT NOT NULL,
        contract_hash TEXT NOT NULL,
        frame INTEGER,
        content_hash TEXT NOT NULL,
        artifact TEXT NOT NULL,
        scene TEXT,
        render_job TEXT,
        engine_version TEXT,
        time_seconds REAL,
        width INTEGER,
        height INTEGER,
        settings TEXT,
        camera TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS facts (
        render_job TEXT PRIMARY KEY,
        production_id TEXT NOT NULL,
        shot_id TEXT NOT NULL,
        facts TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gate_results (
        id TEXT PRIMARY KEY,
        production_id TEXT NOT NULL,
        shot_id TEXT,
        gate TEXT NOT NULL,
        status TEXT NOT NULL,
        result TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS defects (
        id TEXT PRIMARY KEY,
        production_id TEXT NOT NULL,
        shot_id TEXT,
        defect TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shot_reviews (
        id TEXT PRIMARY KEY,
        production_id TEXT NOT NULL,
        shot_id TEXT NOT NULL,
        render_job TEXT NOT NULL,
        source_revision TEXT NOT NULL,
        gates TEXT NOT NULL,
        state TEXT NOT NULL,
        reason TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS final_reviews (
        job TEXT PRIMARY KEY,
        production_id TEXT NOT NULL,
        revision TEXT NOT NULL,
        contract_hash TEXT NOT NULL,
        gates TEXT NOT NULL,
        evidence_id TEXT
      );
      CREATE TABLE IF NOT EXISTS retry_grants (
        production_id TEXT NOT NULL,
        shot_id TEXT NOT NULL,
        extra INTEGER NOT NULL,
        after_attempt INTEGER NOT NULL,
        PRIMARY KEY (production_id, shot_id)
      );
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        production_id TEXT NOT NULL,
        shot_id TEXT,
        source_revision TEXT NOT NULL,
        contract_hash TEXT NOT NULL,
        state TEXT NOT NULL,
        decided_by TEXT,
        gates TEXT,
        state_hash TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS usage (
        id TEXT PRIMARY KEY,
        production_id TEXT NOT NULL,
        usage TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        production_id TEXT NOT NULL,
        shot_id TEXT,
        kind TEXT NOT NULL,
        state TEXT NOT NULL,
        resume_state TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        production_id TEXT NOT NULL,
        shot_id TEXT,
        source_revision TEXT NOT NULL,
        files TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        production_id TEXT,
        kind TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    const addColumn = (table: string, column: string) => {
      const fields = db.prepare(`PRAGMA table_info(${table})`).all();
      if (!fields.some(field => field.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    };
    addColumn("approvals", "render_job");
    addColumn("defects", "review_id");
    addColumn("defects", "defect_id");
    addColumn("shot_reviews", "contract_hash");
    addColumn("shot_reviews", "reviewer");
    addColumn("shot_reviews", "retryable");
    addColumn("jobs", "input_path");
    addColumn("productions", "reference_hashes");
    const interruptedAt = new Date().toISOString();
    db.prepare("UPDATE jobs SET state = 'interrupted', updated_at = ? WHERE state = 'running'").run(interruptedAt);
    this.db = db;
    return db;
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }

  transaction<T>(fn: (db: DatabaseSync) => T): T {
    const db = this.open();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  create(project: string, intent: unknown, sourceRevision: string, contracts: { id: string; contract: unknown }[], retryBudget = 5): ProductionRow {
    return this.transaction((db) => {
      const existing = db.prepare("SELECT state FROM productions WHERE project = ? ORDER BY rowid DESC LIMIT 1").get(project) as { state: string } | undefined;
      if (existing && existing.state !== "CANCELLED" && existing.state !== "APPROVED") throw new DapiError("invalid-input", "This project already has an active production");
      const now = new Date().toISOString();
      const id = randomUUID();
      const intentText = JSON.stringify(intent);
      const contractHash = sha256(JSON.stringify({ intent, contracts }));
      db.prepare("INSERT INTO productions (id, project, state, intent, source_revision, contract_hash, retry_budget, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, project, "BRIEF", intentText, sourceRevision, contractHash, retryBudget, now, now);
      for (const item of contracts) {
        const contract = JSON.stringify(item.contract);
        db.prepare("INSERT INTO shots VALUES (?, ?, ?, ?, ?, 0)").run(id, item.id, contract, "PLANNED", sourceRevision);
        db.prepare("INSERT INTO contract_versions VALUES (?, ?, ?, ?, ?, ?)").run(randomUUID(), id, item.id, sha256(contract), contract, now);
      }
      this.event(db, id, "production_created", { contracts: contracts.map((item) => item.id) }, now);
      return productionRow({ id, project, state: "BRIEF", intent: intentText, source_revision: sourceRevision, contract_hash: contractHash, retry_budget: retryBudget });
    });
  }

  saveFacts(productionId: string, shotId: string, renderJob: string, facts: unknown): void {
    this.transaction((db) => {
      db.prepare("INSERT OR REPLACE INTO facts VALUES (?, ?, ?, ?, ?)").run(renderJob, productionId, shotId, factsJson(facts), new Date().toISOString());
    });
  }

  plan(id: string, contracts: ShotContract[], references: Record<string, string> = {}): void {
    this.transaction(db => {
      const production = this.production(id);
      if (production.state === "CANCELLED" || production.state === "APPROVED") throw new DapiError("invalid-input", "This production is closed");
      const now = new Date().toISOString();
      const hash = sha256(JSON.stringify({ intent: JSON.parse(production.intent), contracts, references, version: randomUUID() }));
      db.prepare("DELETE FROM shots WHERE production_id = ?").run(id);
      db.prepare("DELETE FROM retry_grants WHERE production_id = ?").run(id);
      db.prepare("UPDATE jobs SET state = 'failed', error = 'Plan replaced', updated_at = ? WHERE production_id = ? AND state = 'interrupted'").run(now, id);
      for (const item of contracts) {
        const contract = JSON.stringify(item);
        db.prepare("INSERT INTO shots VALUES (?, ?, ?, 'PLANNED', ?, 0)").run(id, item.id, contract, production.sourceRevision);
        db.prepare("INSERT INTO contract_versions VALUES (?, ?, ?, ?, ?, ?)").run(randomUUID(), id, item.id, hash, contract, now);
      }
      db.prepare("UPDATE productions SET state = 'PLAN_REVIEW', contract_hash = ?, reference_hashes = ?, updated_at = ? WHERE id = ?").run(hash, JSON.stringify(references), now, id);
      this.event(db, id, "plan_submitted", { hash, previous: production.contractHash }, now);
    });
  }

  facts(productionId: string, shotId: string): unknown | null {
    const row = this.open().prepare("SELECT f.facts FROM facts f JOIN jobs j ON j.id = f.render_job WHERE f.production_id = ? AND f.shot_id = ? AND j.kind = 'render' AND j.state = 'succeeded' ORDER BY j.rowid DESC LIMIT 1").get(productionId, shotId) as { facts: string } | undefined;
    return row ? JSON.parse(row.facts) as unknown : null;
  }

  production(id: string): ProductionRow {
    const row = this.open().prepare("SELECT * FROM productions WHERE id = ?").get(id) as SqlProduction | undefined;
    if (!row) throw new DapiError("not-found", `Production ${id} not found`);
    return productionRow(row);
  }

  byProject(project: string): ProductionRow | null {
    const row = this.open().prepare("SELECT * FROM productions WHERE project = ? ORDER BY rowid DESC LIMIT 1").get(project) as SqlProduction | undefined;
    return row ? productionRow(row) : null;
  }

  shots(productionId: string): ShotRow[] {
    return (this.open().prepare("SELECT * FROM shots WHERE production_id = ? ORDER BY rowid").all(productionId) as SqlShot[]).map(shotRow);
  }

  shot(productionId: string, id: string): ShotRow {
    const row = this.open().prepare("SELECT * FROM shots WHERE production_id = ? AND id = ?").get(productionId, id) as SqlShot | undefined;
    if (!row) throw new DapiError("not-found", `Shot ${id} not found`);
    return shotRow(row);
  }

  private productionState(db: DatabaseSync, current: ProductionRow, state: ProductionState): void {
    const now = new Date().toISOString();
    db.prepare("UPDATE productions SET state = ?, updated_at = ? WHERE id = ?").run(state, now, current.id);
    this.event(db, current.id, "production_state", { from: current.state, state }, now);
  }

  setProduction(id: string, state: ProductionState): void {
    this.transaction(db => {
      const current = this.production(id);
      if (current.state === state) return;
      if (!productionTransitions[current.state].includes(state)) throw new DapiError("invalid-input", `Illegal production transition ${current.state} -> ${state}`);
      this.productionState(db, current, state);
    });
  }

  private shotState(db: DatabaseSync, current: ShotRow, state: ShotState, revision = current.sourceRevision): void {
    if (current.state !== state && !transitions[current.state].includes(state)) throw new DapiError("invalid-input", `Illegal shot transition ${current.state} -> ${state}`);
    db.prepare("UPDATE shots SET state = ?, source_revision = ? WHERE production_id = ? AND id = ?").run(state, revision, current.productionId, current.id);
    this.event(db, current.productionId, "shot_state", { id: current.id, from: current.state, state, revision }, new Date().toISOString());
  }

  setShot(productionId: string, id: string, state: ShotState, sourceRevision?: string): void {
    if (state === "APPROVED") throw new DapiError("invalid-input", "Illegal shot transition: approval requires recorded gates");
    this.transaction(db => {
      const current = this.shot(productionId, id);
      if (current.state === "BLOCKED" && (state === "REVISION" || (state === "PREVIEW_RENDER" && (!sourceRevision || sourceRevision === current.sourceRevision || this.retryHold(productionId, id))))) {
        throw new DapiError("invalid-input", "Blocked shot requires a new revision or a retry grant");
      }
      this.shotState(db, current, state, sourceRevision);
    });
  }

  approvePlan(id: string, stateHash: string): void {
    this.transaction(db => {
      const production = this.production(id);
      if (production.state !== "PLAN_REVIEW") throw new DapiError("invalid-input", "No plan is waiting for approval");
      this.approval(db, production, null, null, [], "user", stateHash);
      this.productionState(db, production, "SHOTS");
    });
  }

  syncRevision(id: string, revision: string): void {
    this.transaction(db => {
      const production = this.production(id);
      if (production.sourceRevision === revision || production.state === "CANCELLED") return;
      const now = new Date().toISOString();
      for (const shot of this.shots(id)) if (shot.state === "APPROVED") this.shotState(db, shot, "STALE");
      if (!["BRIEF", "PLAN_REVIEW", "SHOTS"].includes(production.state)) this.productionState(db, production, "SHOTS");
      db.prepare("UPDATE productions SET source_revision = ?, updated_at = ? WHERE id = ?").run(revision, now, id);
      this.event(db, id, "source_revision", { from: production.sourceRevision, to: revision }, now);
    });
  }

  startJob(productionId: string, shotId: string | null, kind: string, resumeState: string, path: string | null = null): JobRow {
    return this.transaction((db) => {
      const now = new Date().toISOString();
      const id = randomUUID();
      const replaced = db.prepare("UPDATE jobs SET state = 'failed', error = 'Superseded by new operation', updated_at = ? WHERE production_id = ? AND shot_id IS ? AND kind = ? AND state = 'interrupted'")
        .run(now, productionId, shotId, kind);
      if (replaced.changes) this.event(db, productionId, "job_resumed", { shotId, kind }, now);
      db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, 'running', ?, NULL, ?, ?, ?)").run(id, productionId, shotId, kind, resumeState, now, now, path);
      this.event(db, productionId, "job_started", { id, shotId, kind }, now);
      return { id, productionId, shotId, kind, state: "running", resumeState, error: null, startedAt: now, path };
    });
  }

  finishJob(id: string, state: "succeeded" | "failed", error: string | null = null): void {
    this.transaction(db => {
      const job = this.job(id);
      if (job.state === "running") this.completeJob(db, job, state, error);
    });
  }

  interrupted(productionId: string): JobRow[] {
    return (this.open().prepare("SELECT * FROM jobs WHERE production_id = ? AND state = 'interrupted' ORDER BY created_at").all(productionId) as SqlJob[]).map(jobRow);
  }

  running(productionId: string): JobRow | null {
    const row = this.open().prepare("SELECT * FROM jobs WHERE production_id = ? AND state = 'running' ORDER BY rowid DESC LIMIT 1").get(productionId) as SqlJob | undefined;
    return row ? jobRow(row) : null;
  }

  checkpoints(productionId: string): ProductionView["checkpoints"] {
    return this.open().prepare(`SELECT id, shot_id AS shot, source_revision AS sourceRevision, created_at AS createdAt FROM checkpoints
      WHERE production_id = ? ORDER BY rowid DESC`).all(productionId) as ProductionView["checkpoints"];
  }

  history(productionId: string): ProductionHistoryEntry[] {
    const rows = this.open().prepare("SELECT created_at, kind, data FROM events WHERE production_id = ? ORDER BY id DESC LIMIT 100").all(productionId) as { created_at: string; kind: string; data: string }[];
    return rows.map(row => {
      const data = JSON.parse(row.data) as { shotId?: string; state?: string; error?: string; kind?: string; extra?: string[] };
      const text = Array.isArray(data.extra) ? `Checkpoint restored. Extra files kept: ${data.extra.join(", ") || "none"}`
        : [row.kind.replaceAll("_", " "), data.kind, data.state, data.error].filter(Boolean).join(": ");
      return { at: row.created_at, kind: row.kind, shot: data.shotId ?? null, text };
    });
  }

  /** Usage already reported is not rolled back if approval, a revision check or the remaining export fails. */
  recordReviewUsage(jobId: string, productionId: string, usage: Usage): void {
    this.open().prepare("INSERT OR IGNORE INTO usage VALUES (?, ?, ?, ?)").run(jobId, productionId, JSON.stringify(usage), new Date().toISOString());
  }

  usage(productionId: string): ProductionView["usage"] {
    const rows = this.open().prepare("SELECT usage FROM usage WHERE production_id = ?").all(productionId) as { usage: string }[];
    const renders = this.open().prepare("SELECT COUNT(*) AS count FROM jobs WHERE production_id = ? AND kind = 'render' AND state = 'succeeded'").get(productionId) as { count: number };
    const usage: ProductionView["usage"] = { reviews: rows.length, renders: renders.count };
    const counters = ["inputTokens", "outputTokens", "cachedInputTokens", "reasoningOutputTokens", "costUsd"] as const;
    const unknown = new Set<string>();
    for (const row of rows) {
      const value = JSON.parse(row.usage) as Usage;
      if (value.partial) usage.partial = true;
      for (const key of counters) if (value[key] === undefined) unknown.add(key);
      for (const key of counters) if (value[key] !== undefined) usage[key] = (usage[key] ?? 0) + value[key];
    }
    if (counters.some(key => unknown.has(key) && usage[key] !== undefined)) usage.partial = true;
    return usage;
  }

  finalReview(productionId: string): FinalReview | null {
    const production = this.production(productionId);
    const row = this.open().prepare(`SELECT * FROM final_reviews WHERE production_id = ? AND revision = ? AND contract_hash = ? ORDER BY rowid DESC LIMIT 1`)
      .get(productionId, production.sourceRevision, production.contractHash) as { job: string; revision: string; contract_hash: string; gates: string; evidence_id: string | null } | undefined;
    return row ? { job: row.job, revision: row.revision, contractHash: row.contract_hash, gates: JSON.parse(row.gates) as GateResult[], evidenceId: row.evidence_id } : null;
  }

  commitFinal(jobId: string, revision: string, gates: GateResult[], records: NewEvidence[]): void {
    this.transaction(db => {
      const job = this.job(jobId);
      const production = this.production(job.productionId);
      this.requireJob(job, production.id, null, "finalize", "running");
      if (production.sourceRevision !== revision || !["SHOTS", "FINAL_REVIEW", "NEEDS_HUMAN_REVIEW", "BLOCKED"].includes(production.state)
        || !this.shots(production.id).every(shot => shot.state === "APPROVED" && shot.sourceRevision === revision)
        || gates[0]?.gate !== "G6" || (gates.length !== 1 && (gates.length !== 3 || gates[1]?.gate !== "G8" || gates[2]?.gate !== "G9"))
        || gates.some(gate => gate.sourceRevision !== revision)
        || records.some(row => row.productionId !== production.id || row.shotId !== null || row.renderJob !== jobId || row.sourceRevision !== revision || row.contractHash !== production.contractHash)) {
        throw new DapiError("invalid-input", "Final review does not match the current plan, source, and evidence");
      }
      const files = records.filter(row => row.kind === "encoded-file");
      if (gates.length === 3 && files.length !== 1) throw new DapiError("invalid-input", "Final review requires the checked file");
      const now = new Date().toISOString();
      for (const row of records) this.insertEvidenceRow(db, row);
      this.recordGates(db, production.id, null, jobId, gates, now);
      db.prepare("INSERT INTO final_reviews VALUES (?, ?, ?, ?, ?, ?)").run(jobId, production.id, revision, production.contractHash, JSON.stringify(gates), files[0]?.id ?? null);
      this.productionState(db, production, gates.length === 3 ? "FINAL_REVIEW" : "BLOCKED");
      this.completeJob(db, job, "succeeded");
    });
  }

  approveFinal(id: string, stateHash: string, evidenceId: string): void {
    this.transaction(db => {
      const production = this.production(id);
      const final = this.finalReview(id);
      if (production.state !== "FINAL_REVIEW" || !final || final.evidenceId !== evidenceId || final.gates.length !== 3 || !final.gates.every(gate => passes(gate) || (gate.gate === "G6" && gate.status === "NEEDS_HUMAN_REVIEW" && !gate.defects.some(item => item.severity !== "minor")))) {
        throw new DapiError("invalid-input", "No passing final review is waiting for approval");
      }
      this.approval(db, production, null, final.job, final.gates, "user", stateHash);
      this.productionState(db, production, "APPROVED");
    });
  }

  private insertEvidenceRow(db: DatabaseSync, record: NewEvidence): void {
    db.prepare(`INSERT INTO evidence (id, production_id, shot_id, kind, source_revision, contract_hash, frame,
      content_hash, artifact, scene, render_job, engine_version, time_seconds, width, height, settings, camera, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(record.id, record.productionId, record.shotId, record.kind, record.sourceRevision, record.contractHash,
        record.frame, record.contentHash, record.artifact, record.scene, record.renderJob, record.engineVersion,
        record.timeSeconds, record.width, record.height, record.settings, record.camera, new Date().toISOString());
  }

  evidenceForShot(productionId: string, shotId: string): EvidenceRecord[] {
    return this.open().prepare("SELECT * FROM evidence WHERE production_id = ? AND shot_id = ? ORDER BY rowid").all(productionId, shotId) as EvidenceRecord[];
  }

  evidenceForJob(jobId: string): EvidenceRecord[] {
    return this.open().prepare("SELECT * FROM evidence WHERE render_job = ? ORDER BY frame, rowid").all(jobId) as EvidenceRecord[];
  }

  evidenceForProject(project: string): EvidenceRecord[] {
    return this.open().prepare(`SELECT e.* FROM evidence e JOIN productions p ON p.id = e.production_id
      JOIN jobs j ON j.id = e.render_job WHERE p.project = ? AND j.state = 'succeeded' ORDER BY e.rowid`).all(project) as EvidenceRecord[];
  }

  evidence(id: string): EvidenceRecord {
    const row = this.open().prepare("SELECT * FROM evidence WHERE id = ?").get(id) as EvidenceRecord | undefined;
    if (!row) throw new DapiError("not-found", `Evidence ${id} not found`);
    return row;
  }

  renderFacts(jobId: string): RenderFacts | null {
    const row = this.open().prepare("SELECT facts FROM facts WHERE render_job = ?").get(jobId) as { facts: string } | undefined;
    return row ? JSON.parse(row.facts) as RenderFacts : null;
  }

  job(id: string): JobRow {
    const row = this.open().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as SqlJob | undefined;
    if (!row) throw new DapiError("not-found", "Production job not found");
    return jobRow(row);
  }

  private requireJob(job: JobRow, productionId: string, shotId: string | null, kind: string, state: JobRow["state"]): void {
    if (job.productionId !== productionId || job.shotId !== shotId || job.kind !== kind || job.state !== state) {
      throw new DapiError("invalid-input", "Job does not belong to this production, shot, or operation");
    }
  }

  private completeJob(db: DatabaseSync, job: JobRow, state: "succeeded" | "failed", error: string | null = null): void {
    const now = new Date().toISOString();
    db.prepare("UPDATE jobs SET state = ?, error = ?, updated_at = ? WHERE id = ?").run(state, error, now, job.id);
    this.event(db, job.productionId, "job_finished", { id: job.id, state, error }, now);
  }

  latestRender(productionId: string, shotId: string): StoredRender | null {
    const row = this.open().prepare(`SELECT j.*, f.facts FROM jobs j JOIN facts f ON f.render_job = j.id
      WHERE j.production_id = ? AND j.shot_id = ? AND j.kind = 'render' AND j.state = 'succeeded'
        AND EXISTS (SELECT 1 FROM evidence e WHERE e.render_job = j.id AND e.contract_hash = ?) ORDER BY j.rowid DESC LIMIT 1`)
      .get(productionId, shotId, this.production(productionId).contractHash) as (SqlJob & { facts: string }) | undefined;
    return row ? { job: jobRow(row), evidence: this.evidenceForJob(row.id), facts: JSON.parse(row.facts) as RenderFacts } : null;
  }

  private readRender(production: ProductionRow, shot: ShotRow, renderJob: string, revision = shot.sourceRevision): StoredRender {
    const render = this.latestRender(production.id, shot.id);
    if (!render || render.job.id !== renderJob) throw new DapiError("invalid-input", "Only the latest successful render can be reviewed");
    this.validateEvidence(production, shot.id, renderJob, revision, render.evidence);
    const samples = render.evidence.filter(item => item.kind === "preview-frame");
    if (samples.length !== render.facts.plan.length || !render.facts.plan.every(item => samples.some(sample => sample.frame === item.frame))) {
      throw new DapiError("invalid-input", "Render evidence does not match the frame plan");
    }
    for (const record of samples) this.readArtifact(record.artifact, record.content_hash);
    return render;
  }

  private validateEvidence(production: ProductionRow, shotId: string | null, jobId: string, revision: string, records: EvidenceRecord[]): void {
    if (!records.length || records.some(row => row.production_id !== production.id || row.shot_id !== shotId || row.render_job !== jobId
      || row.source_revision !== revision || row.contract_hash !== production.contractHash)) {
      throw new DapiError("invalid-input", "Evidence revision, contract, or render job does not match");
    }
  }

  private approval(db: DatabaseSync, production: ProductionRow, shotId: string | null, renderJob: string | null,
    gates: GateResult[], decidedBy: string, stateHash: string | null, state = "approved"): void {
    db.prepare(`INSERT INTO approvals (id, production_id, shot_id, source_revision, contract_hash, state, decided_by, gates, state_hash, created_at, render_job)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), production.id, shotId, production.sourceRevision, production.contractHash, state, decidedBy,
        JSON.stringify(gates), stateHash, new Date().toISOString(), renderJob);
  }

  approvedJob(productionId: string, shotId: string): string | null {
    const row = this.open().prepare(`SELECT render_job FROM approvals WHERE production_id = ? AND shot_id = ? AND contract_hash = ? AND state = 'approved' ORDER BY rowid DESC LIMIT 1`)
      .get(productionId, shotId, this.production(productionId).contractHash) as { render_job: string | null } | undefined;
    return row?.render_job ?? null;
  }

  private recordGates(db: DatabaseSync, productionId: string, shotId: string | null, reviewId: string, gates: GateResult[], now: string): void {
    for (const gate of gates) {
      db.prepare("INSERT INTO gate_results VALUES (?, ?, ?, ?, ?, ?, ?)").run(randomUUID(), productionId, shotId, gate.gate, gate.status, JSON.stringify(gate), now);
      for (const defect of gate.defects) {
        db.prepare("INSERT INTO defects (id, production_id, shot_id, defect, created_at, review_id, defect_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(randomUUID(), productionId, shotId, JSON.stringify(defect), now, reviewId, defect.id);
      }
    }
  }

  commitRender(jobId: string, revision: string, facts: RenderFacts, evidence: NewEvidence[], carry?: { job: string; revision: string }): void {
    this.transaction(db => {
      const job = this.job(jobId);
      if (!job.shotId) throw new DapiError("invalid-input", "Render job has no shot");
      const production = this.production(job.productionId);
      const shot = this.shot(production.id, job.shotId);
      this.requireJob(job, production.id, shot.id, "render", "running");
      if (production.state !== "SHOTS" || production.sourceRevision !== revision) throw new DapiError("invalid-input", "Render revision is stale");
      if (shot.state === "BLOCKED" && (shot.sourceRevision === revision || this.retryHold(production.id, shot.id))) throw new DapiError("invalid-input", "Shot is blocked");
      if (carry && (shot.state !== "STALE" || this.approvedJob(production.id, shot.id) !== carry.job || shot.sourceRevision !== carry.revision)) {
        throw new DapiError("invalid-input", "Cannot carry an approval from that revision");
      }
      if (evidence.some(row => row.productionId !== production.id || row.shotId !== shot.id || row.renderJob !== jobId || row.sourceRevision !== revision || row.contractHash !== production.contractHash)) {
        throw new DapiError("invalid-input", "Evidence does not belong to this render");
      }
      const samples = evidence.filter(row => row.kind === "preview-frame");
      const planned = new Set(facts.plan.map(item => item.frame));
      if (!planned.size || planned.size !== facts.plan.length || samples.length !== planned.size || new Set(samples.map(row => row.frame)).size !== planned.size
        || samples.some(row => row.frame === null || !planned.has(row.frame))) throw new DapiError("invalid-input", "Render evidence does not match its frame plan");
      const now = new Date().toISOString();
      for (const row of evidence) this.insertEvidenceRow(db, row);
      db.prepare("INSERT INTO facts VALUES (?, ?, ?, ?, ?)").run(jobId, production.id, shot.id, factsJson(facts), now);
      if (carry) {
        const approved = db.prepare("SELECT gates FROM approvals WHERE production_id = ? AND shot_id = ? AND render_job = ? AND state = 'approved' ORDER BY rowid DESC LIMIT 1")
          .get(production.id, shot.id, carry.job) as { gates: string } | undefined;
        const oldGates = JSON.parse(approved?.gates ?? "[]") as GateResult[];
        if (oldGates.length !== SHOT_GATES.size) throw new DapiError("invalid-input", "Prior approval has no complete gate results");
        const prior = this.evidenceForJob(carry.job).filter(row => row.kind === "preview-frame");
        const current = evidence.filter(row => row.kind === "preview-frame");
        if (prior.length !== current.length || !prior.every(row => current.some(item => item.frame === row.frame && item.contentHash === row.content_hash))) {
          throw new DapiError("invalid-input", "Approved pixels changed during regression check");
        }
        for (const row of prior) this.readArtifact(row.artifact, row.content_hash);
        const ids = current.map(row => row.id);
        const gates = oldGates.map(gate => ({ ...gate, evidence: ids, sourceRevision: revision, createdAt: now }));
        db.prepare("INSERT INTO shot_reviews VALUES (?, ?, ?, ?, ?, ?, 'APPROVED', NULL, ?, ?, 'regression', NULL)")
          .run(jobId, production.id, shot.id, jobId, revision, JSON.stringify(gates), now, production.contractHash);
        this.recordGates(db, production.id, shot.id, jobId, gates, now);
        this.approval(db, production, shot.id, jobId, gates, "regression", null);
        this.event(db, production.id, "approval_carried", { shotId: shot.id, from: carry, to: { job: jobId, revision } }, now);
        this.shotState(db, shot, "APPROVED", revision);
      } else {
        this.shotState(db, shot, "PREVIEW_RENDER", revision);
        this.shotState(db, { ...shot, state: "PREVIEW_RENDER", sourceRevision: revision }, "VISUAL_REVIEW");
      }
      this.completeJob(db, job, "succeeded");
    });
  }

  reviewStatus(productionId: string, shotId: string): (StoredReview & { results: GateResult[] }) | null {
    const row = this.open().prepare("SELECT * FROM shot_reviews WHERE production_id = ? AND shot_id = ? AND contract_hash = ? ORDER BY rowid DESC LIMIT 1")
      .get(productionId, shotId, this.production(productionId).contractHash) as StoredReview | undefined;
    return row ? { ...row, results: JSON.parse(row.gates) as GateResult[] } : null;
  }

  retryHold(productionId: string, shotId: string): string | null {
    const reason = this.reviewStatus(productionId, shotId)?.reason;
    return reason && reason !== "measurement" ? reason : null;
  }

  reviewFailures(renderJob: string): number {
    return (this.open().prepare("SELECT COUNT(*) AS count FROM shot_reviews WHERE render_job = ? AND retryable IS NOT NULL").get(renderJob) as { count: number }).count;
  }

  retryStatus(productionId: string, shotId: string): { budget: number; attempts: Attempt[]; spent: number } {
    const production = this.production(productionId);
    const grant = this.open().prepare("SELECT extra, after_attempt FROM retry_grants WHERE production_id = ? AND shot_id = ?").get(productionId, shotId) as { extra: number; after_attempt: number } | undefined;
    const rows = this.open().prepare(`SELECT rowid, source_revision, gates FROM shot_reviews
      WHERE production_id = ? AND shot_id = ? AND contract_hash = ? AND state IN ('REVISION', 'BLOCKED') AND reason IS NOT 'measurement' ORDER BY rowid`)
      .all(productionId, shotId, production.contractHash) as { rowid: number; source_revision: string; gates: string }[];
    return {
      budget: production.retryBudget + (grant?.extra ?? 0), spent: rows.length,
      attempts: rows.filter(row => row.rowid > (grant?.after_attempt ?? 0)).map(row => ({ sourceRevision: row.source_revision, defects: (JSON.parse(row.gates) as GateResult[]).flatMap(gate => gate.defects) })),
    };
  }

  recordResults(productionId: string, shotId: string, reviewJob: string, renderJob: string, gates: GateResult[], hold: string | null, checkpoint?: Record<string, string>, reviewer: string | null = null, retryable: string | null = null): ShotState {
    return this.transaction(db => {
      const production = this.production(productionId);
      const current = this.shot(productionId, shotId);
      const job = this.job(reviewJob);
      this.requireJob(job, productionId, shotId, "review", "running");
      if (production.state !== "SHOTS" || current.sourceRevision !== production.sourceRevision) throw new DapiError("invalid-input", "Review revision is stale");
      const render = this.readRender(production, current, renderJob);
      const ids = new Set(render.evidence.filter(row => row.kind === "preview-frame").map(row => row.id));
      if (new Set(gates.map(gate => gate.gate)).size !== SHOT_GATES.size || gates.length !== SHOT_GATES.size
        || gates.some(gate => !SHOT_GATES.has(gate.gate) || gate.sourceRevision !== current.sourceRevision
          || gate.evidence.length !== ids.size || new Set(gate.evidence).size !== ids.size || gate.evidence.some(id => !ids.has(id))
          || (gate.status === "NOT_APPLICABLE" && !gate.reason?.trim()))) {
        throw new DapiError("invalid-input", "Gate results do not match the complete render evidence");
      }
      const result = shotState(gates);
      const state = result === "REVISION" && hold ? "BLOCKED" : result;
      if (state === "APPROVED" && (!gates.every(passes) || !checkpoint)) throw new DapiError("invalid-input", "Approval requires passing gates and a checkpoint");
      const now = new Date().toISOString();
      db.prepare("INSERT INTO shot_reviews VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(reviewJob, productionId, shotId, renderJob,
        current.sourceRevision, JSON.stringify(gates), state, state === "BLOCKED" ? hold ?? "measurement" : null, now, production.contractHash, reviewer, retryable);
      this.recordGates(db, productionId, shotId, reviewJob, gates, now);
      if (result === "REVISION") db.prepare("UPDATE shots SET retries = retries + 1 WHERE production_id = ? AND id = ?").run(productionId, shotId);
      if (state === "APPROVED") {
        this.approval(db, production, shotId, renderJob, gates, "judge", null);
        this.saveCheckpoint(db, productionId, shotId, current.sourceRevision, checkpoint!);
      }
      this.shotState(db, current, state);
      this.completeJob(db, job, "succeeded");
      return state;
    });
  }

  decideShot(productionId: string, shotId: string, approve: boolean, stateHash: string, checkpoint?: Record<string, string>): void {
    this.transaction(db => {
      const production = this.production(productionId);
      const shot = this.shot(productionId, shotId);
      const review = this.reviewStatus(productionId, shotId);
      if (production.state !== "SHOTS" || shot.state !== "NEEDS_HUMAN_REVIEW" || !review || shot.sourceRevision !== production.sourceRevision) {
        throw new DapiError("invalid-input", "No current shot review is waiting for a person");
      }
      this.readRender(production, shot, review.render_job);
      if (approve && (!checkpoint || review.results.some(gate => gate.status === "FAIL" || gate.status === "BLOCKED" || gate.status === "STALE"))) {
        throw new DapiError("invalid-input", "A human decision cannot override failed measurements or missing evidence");
      }
      this.approval(db, production, shotId, review.render_job, review.results, "user", stateHash, approve ? "approved" : "rejected");
      if (approve) this.saveCheckpoint(db, productionId, shotId, shot.sourceRevision, checkpoint!);
      this.shotState(db, shot, approve ? "APPROVED" : "REVISION");
    });
  }

  grantRetries(productionId: string, shotId: string, stateHash: string): void {
    this.transaction(db => {
      const shot = this.shot(productionId, shotId);
      const review = this.reviewStatus(productionId, shotId);
      if (shot.state !== "BLOCKED" || !review?.reason || review.reason === "measurement") throw new DapiError("invalid-input", "Shot is not blocked by the retry limit");
      const latest = db.prepare("SELECT rowid FROM shot_reviews WHERE id = ?").get(review.id) as { rowid: number };
      db.prepare(`INSERT INTO retry_grants VALUES (?, ?, 5, ?) ON CONFLICT (production_id, shot_id)
        DO UPDATE SET extra = extra + 5, after_attempt = excluded.after_attempt`).run(productionId, shotId, latest.rowid);
      this.shotState(db, shot, "REVISION");
      this.event(db, productionId, "retry_granted", { shotId, stateHash, decidedBy: "user", extra: 5 }, new Date().toISOString());
    });
  }

  artifact(bytes: Uint8Array): { hash: string; path: string } {
    const hash = sha256(bytes);
    const path = join(this.artifactDir, hash);
    mkdirSync(this.artifactDir, { recursive: true });
    if (existsSync(path)) {
      if (sha256(readFileSync(path)) !== hash) {
        const temp = `${path}.${randomUUID()}.tmp`;
        writeFileSync(temp, bytes);
        renameSync(temp, path);
      }
      return { hash, path };
    }
    const temp = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temp, bytes);
    renameSync(temp, path);
    return { hash, path };
  }

  async importArtifact(source: string, signal: AbortSignal): Promise<{ hash: string; path: string }> {
    mkdirSync(this.artifactDir, { recursive: true });
    const temp = join(this.artifactDir, `${randomUUID()}.tmp`);
    const digest = createHash("sha256");
    try {
      await pipeline(createReadStream(source), new Transform({ transform(chunk: Buffer, _encoding, done) {
        digest.update(chunk);
        done(null, chunk);
      } }), createWriteStream(temp, { flags: "wx", mode: 0o600 }), { signal });
      const hash = digest.digest("hex");
      const path = join(this.artifactDir, hash);
      renameSync(temp, path);
      return { hash, path };
    } finally {
      await unlink(temp).catch(() => {});
    }
  }

  readArtifact(path: string, expected: string): Uint8Array {
    this.checkArtifactPath(path, expected);
    const bytes = readFileSync(path);
    if (sha256(bytes) !== expected) throw new DapiError("invalid-input", "Artifact hash mismatch");
    return bytes;
  }

  /** A copy of an export a finalize made, to be dropped unless a final review ends up holding it. */
  noteImport(jobId: string, path: string): void {
    this.transaction(db => this.event(db, this.job(jobId).productionId, "export_imported", { jobId, path }, new Date().toISOString()));
  }

  /** Exports no committed evidence refers to and no running job is checking. */
  dropUnusedImports(): void {
    const rows = this.open().prepare(`SELECT DISTINCT json_extract(data, '$.path') AS path FROM events WHERE kind = 'export_imported'
      AND json_extract(data, '$.path') NOT IN (SELECT artifact FROM evidence)
      AND json_extract(data, '$.path') NOT IN (SELECT json_extract(e.data, '$.path') FROM events e JOIN jobs j ON j.id = json_extract(e.data, '$.jobId') WHERE e.kind = 'export_imported' AND j.state = 'running')`).all() as { path: string }[];
    for (const { path } of rows) if (dirname(path) === this.artifactDir) rmSync(path, { force: true });
  }

  checkArtifactPath(path: string, expected: string): void {
    if (!/^[a-f0-9]{64}$/.test(expected) || path !== join(this.artifactDir, expected)) throw new DapiError("invalid-input", "Artifact path does not match its hash");
  }

  checkpoint(productionId: string, shotId: string | null, sourceRevision: string, files: Record<string, string>): string {
    return this.transaction(db => this.saveCheckpoint(db, productionId, shotId, sourceRevision, files));
  }

  private saveCheckpoint(db: DatabaseSync, productionId: string, shotId: string | null, sourceRevision: string, files: Record<string, string>): string {
    const id = randomUUID();
    const now = new Date().toISOString();
    db.prepare("INSERT INTO checkpoints VALUES (?, ?, ?, ?, ?, ?)").run(id, productionId, shotId, sourceRevision, JSON.stringify(files), now);
    this.event(db, productionId, "checkpoint", { id, shotId }, now);
    return id;
  }

  checkpointFiles(id: string, productionId: string): Record<string, string> {
    const row = this.open().prepare("SELECT files FROM checkpoints WHERE id = ? AND production_id = ?").get(id, productionId) as { files: string } | undefined;
    if (!row) throw new DapiError("not-found", `Checkpoint ${id} not found`);
    return JSON.parse(row.files) as Record<string, string>;
  }

  recordRestore(productionId: string, checkpointId: string, extra: string[]): void {
    this.transaction(db => this.event(db, productionId, "checkpoint_restored", { checkpointId, extra }, new Date().toISOString()));
  }

  private event(db: DatabaseSync, productionId: string, kind: string, data: unknown, createdAt: string): void {
    db.prepare("INSERT INTO events(production_id, kind, data, created_at) VALUES (?, ?, ?, ?)").run(productionId, kind, JSON.stringify(data), createdAt);
  }
}

export type EvidenceRecord = SqlEvidence;
