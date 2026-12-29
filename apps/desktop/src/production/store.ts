/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DapiError } from "@orbital/dapi";

import type { GateResult, ShotState } from "@orbital/dapi";

export type ProductionRow = {
  id: string;
  project: string;
  state: string;
  intent: string;
  sourceRevision: string;
  contractHash: string;
  retryBudget: number;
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
};

type SqlProduction = {
  id: string;
  project: string;
  state: string;
  intent: string;
  source_revision: string;
  contract_hash: string;
  retry_budget: number;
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
};

const transitions: Record<ShotState, readonly ShotState[]> = {
  PLANNED: ["BLOCKING", "PREVIEW_RENDER", "CANCELLED", "STALE"],
  BLOCKING: ["PREVIEW_RENDER", "BLOCKED", "CANCELLED"],
  PREVIEW_RENDER: ["VISUAL_REVIEW", "BLOCKED", "CANCELLED"],
  VISUAL_REVIEW: ["MOTION_REVIEW", "REVISION", "NEEDS_HUMAN_REVIEW", "BLOCKED", "CANCELLED"],
  MOTION_REVIEW: ["APPROVED", "REVISION", "NEEDS_HUMAN_REVIEW", "BLOCKED", "CANCELLED"],
  REVISION: ["PREVIEW_RENDER", "BLOCKED", "CANCELLED"],
  APPROVED: ["STALE"],
  STALE: ["PREVIEW_RENDER", "BLOCKED", "CANCELLED"],
  BLOCKED: ["CANCELLED"],
  NEEDS_HUMAN_REVIEW: ["PLANNED", "CANCELLED"],
  CANCELLED: [],
};

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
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
      const existing = db.prepare("SELECT state FROM productions WHERE project = ? ORDER BY created_at DESC LIMIT 1").get(project) as { state: string } | undefined;
      if (existing && existing.state !== "CANCELLED" && existing.state !== "APPROVED") throw new DapiError("invalid-input", "This project already has an active production");
      const now = new Date().toISOString();
      const id = randomUUID();
      const intentText = JSON.stringify(intent);
      const contractHash = sha256(JSON.stringify({ intent, contracts }));
      db.prepare("INSERT INTO productions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, project, "BRIEF", intentText, sourceRevision, contractHash, retryBudget, now, now);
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
      db.prepare("INSERT OR REPLACE INTO facts VALUES (?, ?, ?, ?, ?)").run(renderJob, productionId, shotId, JSON.stringify(facts), new Date().toISOString());
    });
  }

  facts(productionId: string, shotId: string): unknown | null {
    const row = this.open().prepare("SELECT facts FROM facts WHERE production_id = ? AND shot_id = ? ORDER BY created_at DESC LIMIT 1").get(productionId, shotId) as { facts: string } | undefined;
    return row ? JSON.parse(row.facts) as unknown : null;
  }

  production(id: string): ProductionRow {
    const row = this.open().prepare("SELECT * FROM productions WHERE id = ?").get(id) as SqlProduction | undefined;
    if (!row) throw new DapiError("not-found", `Production ${id} not found`);
    return productionRow(row);
  }

  byProject(project: string): ProductionRow | null {
    const row = this.open().prepare("SELECT * FROM productions WHERE project = ?").get(project) as SqlProduction | undefined;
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

  setProduction(id: string, state: string): void {
    this.transaction((db) => {
      const current = this.production(id);
      const allowed: Record<string, readonly string[]> = { BRIEF: ["PLAN_REVIEW", "CANCELLED"], PLAN_REVIEW: ["SHOTS", "CANCELLED"], SHOTS: ["CONTINUITY_REVIEW", "FINAL_RENDER", "CANCELLED"], CONTINUITY_REVIEW: ["FINAL_RENDER", "BLOCKED", "CANCELLED"], FINAL_RENDER: ["FINAL_REVIEW", "BLOCKED", "CANCELLED"], FINAL_REVIEW: ["APPROVED", "BLOCKED", "CANCELLED"], BLOCKED: ["CANCELLED"], APPROVED: [], CANCELLED: [] };
      if (current.state !== state && !allowed[current.state]?.includes(state)) throw new DapiError("invalid-input", `Illegal production transition ${current.state} -> ${state}`);
      db.prepare("UPDATE productions SET state = ?, updated_at = ? WHERE id = ?").run(state, new Date().toISOString(), id);
      this.event(db, id, "production_state", { state }, new Date().toISOString());
    });
  }

  setShot(productionId: string, id: string, state: ShotState, sourceRevision?: string): void {
    this.transaction((db) => {
      const current = this.shot(productionId, id);
      if (current.state !== state && !transitions[current.state].includes(state)) throw new DapiError("invalid-input", `Illegal shot transition ${current.state} -> ${state}`);
      db.prepare("UPDATE shots SET state = ?, source_revision = COALESCE(?, source_revision) WHERE production_id = ? AND id = ?").run(state, sourceRevision ?? null, productionId, id);
      this.event(db, productionId, "shot_state", { id, from: current.state, state }, new Date().toISOString());
    });
  }

  startJob(productionId: string, shotId: string | null, kind: string, resumeState: string): JobRow {
    return this.transaction((db) => {
      const now = new Date().toISOString();
      const id = randomUUID();
      db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, 'running', ?, NULL, ?, ?)").run(id, productionId, shotId, kind, resumeState, now, now);
      this.event(db, productionId, "job_started", { id, shotId, kind }, now);
      return { id, productionId, shotId, kind, state: "running", resumeState, error: null };
    });
  }

  finishJob(id: string, state: "succeeded" | "failed", error: string | null = null): void {
    this.transaction((db) => {
      db.prepare("UPDATE jobs SET state = ?, error = ?, updated_at = ? WHERE id = ?").run(state, error, new Date().toISOString(), id);
      const row = db.prepare("SELECT production_id FROM jobs WHERE id = ?").get(id) as { production_id: string } | undefined;
      if (row) this.event(db, row.production_id, "job_finished", { id, state, error }, new Date().toISOString());
    });
  }

  interrupted(productionId: string): JobRow[] {
    return (this.open().prepare("SELECT * FROM jobs WHERE production_id = ? AND state = 'interrupted' ORDER BY created_at").all(productionId) as SqlJob[]).map(jobRow);
  }

  insertEvidence(record: { id: string; productionId: string; shotId: string; kind: string; sourceRevision: string; contractHash: string; frame: number; contentHash: string; artifact: string; scene: string; renderJob: string; engineVersion: string; timeSeconds: number; width: number; height: number; settings: string; camera: string | null }): void {
    this.transaction((db) => {
      db.prepare("INSERT INTO evidence VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(record.id, record.productionId, record.shotId, record.kind, record.sourceRevision, record.contractHash, record.frame, record.contentHash, record.artifact, record.scene, record.renderJob, record.engineVersion, record.timeSeconds, record.width, record.height, record.settings, record.camera, new Date().toISOString());
    });
  }

  evidenceForShot(productionId: string, shotId: string): EvidenceRecord[] {
    return this.open().prepare("SELECT * FROM evidence WHERE production_id = ? AND shot_id = ? ORDER BY frame").all(productionId, shotId) as EvidenceRecord[];
  }

  evidence(id: string): EvidenceRecord {
    const row = this.open().prepare("SELECT * FROM evidence WHERE id = ?").get(id) as EvidenceRecord | undefined;
    if (!row) throw new DapiError("not-found", `Evidence ${id} not found`);
    return row;
  }

  recordResults(productionId: string, shotId: string, gates: GateResult[], state: ShotState, sourceRevision?: string, contractHash?: string): void {
    this.transaction((db) => {
      const now = new Date().toISOString();
      const required = new Set(["G0", "G1", "G2", "G3", "G4", "G5", "G7"]);
      const seen = new Set<string>();
      for (const gate of gates) {
        if (seen.has(gate.gate) || !required.has(gate.gate)) throw new DapiError("invalid-input", "Malformed gate results");
        seen.add(gate.gate);
        if (gate.status === "PASS" && gate.sourceRevision !== sourceRevision) throw new DapiError("invalid-input", "Gate source revision does not match the render");
        if (gate.status === "NOT_APPLICABLE" && !gate.reason) throw new DapiError("invalid-input", "NOT_APPLICABLE gates require a reason");
      }
      if (state === "APPROVED" && [...required].some((gate) => !seen.has(gate))) throw new DapiError("invalid-input", "Every required gate must have exactly one result");
      if (state === "APPROVED" && gates.some((gate) => gate.status !== "PASS" && gate.status !== "NOT_APPLICABLE")) throw new DapiError("invalid-input", "Only passing gates can approve a shot");
      for (const gate of gates) {
        db.prepare("INSERT INTO gate_results VALUES (?, ?, ?, ?, ?, ?, ?)").run(randomUUID(), productionId, shotId, gate.gate, gate.status, JSON.stringify(gate), now);
        for (const defect of gate.defects) db.prepare("INSERT INTO defects VALUES (?, ?, ?, ?, ?)").run(randomUUID(), productionId, shotId, JSON.stringify({ defectId: defect.id, ...defect }), now);
      }
      const current = this.shot(productionId, shotId);
      if (current.state !== state && !transitions[current.state].includes(state)) throw new DapiError("invalid-input", `Illegal shot transition ${current.state} -> ${state}`);
      db.prepare("UPDATE shots SET state = ? WHERE production_id = ? AND id = ?").run(state, productionId, shotId);
      if (state === "APPROVED") db.prepare("INSERT INTO approvals VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?)").run(randomUUID(), productionId, shotId, sourceRevision ?? "", contractHash ?? "", now, null, JSON.stringify(gates), null);
      this.event(db, productionId, "gate_results", { shotId, state, gates: gates.map((gate) => gate.gate) }, now);
    });
  }

  approveShot(productionId: string, shotId: string, sourceRevision: string, contractHash: string, decidedBy: string, gates: GateResult[], stateHash: string): void {
    this.transaction((db) => {
      if (this.shot(productionId, shotId).state !== "APPROVED") throw new DapiError("invalid-input", "Shot has no recorded passing gates");
      db.prepare("INSERT INTO approvals VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?)").run(randomUUID(), productionId, shotId, sourceRevision, contractHash, new Date().toISOString(), decidedBy, JSON.stringify(gates), stateHash);
      this.event(db, productionId, "shot_approved", { shotId }, new Date().toISOString());
    });
  }

  retryCount(productionId: string, shotId: string): number {
    return this.shot(productionId, shotId).retries;
  }

  incrementRetries(productionId: string, shotId: string): number {
    return this.transaction((db) => {
      const shot = this.shot(productionId, shotId);
      const budget = this.production(productionId).retryBudget;
      if (shot.retries >= budget) throw new DapiError("unsupported", "Shot retry budget exhausted");
      const retries = shot.retries + 1;
      db.prepare("UPDATE shots SET retries = ? WHERE production_id = ? AND id = ?").run(retries, productionId, shotId);
      this.event(db, productionId, "retry_granted", { shotId, retries }, new Date().toISOString());
      return retries;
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

  readArtifact(path: string, expected: string): Uint8Array {
    const bytes = readFileSync(path);
    if (sha256(bytes) !== expected) throw new DapiError("invalid-input", "Artifact hash mismatch");
    return bytes;
  }

  checkpoint(productionId: string, shotId: string | null, sourceRevision: string, files: Record<string, string>): string {
    return this.transaction((db) => {
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare("INSERT INTO checkpoints VALUES (?, ?, ?, ?, ?, ?)").run(id, productionId, shotId, sourceRevision, JSON.stringify(files), now);
      this.event(db, productionId, "checkpoint", { id, shotId }, now);
      return id;
    });
  }

  checkpointFiles(id: string): Record<string, string> {
    const row = this.open().prepare("SELECT files FROM checkpoints WHERE id = ?").get(id) as { files: string } | undefined;
    if (!row) throw new DapiError("not-found", `Checkpoint ${id} not found`);
    return JSON.parse(row.files) as Record<string, string>;
  }

  private event(db: DatabaseSync, productionId: string, kind: string, data: unknown, createdAt: string): void {
    db.prepare("INSERT INTO events(production_id, kind, data, created_at) VALUES (?, ?, ?, ?)").run(productionId, kind, JSON.stringify(data), createdAt);
  }
}

export type EvidenceRecord = SqlEvidence;
