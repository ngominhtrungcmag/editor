/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The film production harness's contracts: what the author plans, what the
// renderer measures, what the reviewer answers and what main decides. Frames
// are relative to the scene's workarea start (the clock `capture` uses);
// screen coordinates are 0..1 of the canvas, origin top left, x/y the centre.

import { z } from "zod";
import { SceneId } from "./schemas";

const Id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i);
const Text = z.string().trim().min(1).max(2000);
const Unit = z.number().min(0).max(1);
const Frame = z.int().min(0);

export const GateId = z.enum(["G0", "G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8", "G9"]);
export const GateStatus = z.enum(["PASS", "FAIL", "BLOCKED", "STALE", "NEEDS_HUMAN_REVIEW", "NOT_APPLICABLE"]);
export const Severity = z.enum(["critical", "major", "minor"]);

/** Something a viewer can confirm by looking or listening. Only gates a reviewer judges: the app measures the others itself. */
export const Requirement = z.object({ id: Id, gate: z.enum(["G0", "G3", "G4", "G5", "G7"]), text: Text, severity: Severity });

/** `path` is inside the project. Its bytes are hashed at approval, so it can neither change nor pose as a render. */
export const Reference = z.object({ path: z.string().min(1), kind: z.enum(["reference", "storyboard"]), note: Text.optional() });

export const CreativeIntent = z.object({
  objective: Text,
  audience: Text,
  narrative: Text,
  /** Named art, camera, lighting, animation, pacing, character and environment direction. */
  direction: z.record(z.string(), Text),
  palette: z.array(z.string()).max(24),
  typography: z.array(z.string()).max(12),
  mandatory: z.array(Requirement).min(1).max(50),
  preferences: z.array(Text).max(50),
  prohibitions: z.array(Requirement).max(50),
  references: z.array(Reference).max(20),
  delivery: z.object({
    width: z.int().positive(),
    height: z.int().positive(),
    fps: z.number().positive(),
    durationSeconds: z.number().positive().optional(),
    audio: z.boolean(),
  }),
});

/** `node` is a JSX id. For a 3D object, `node` is the surface and `object3d` the object's name in the inspected scene. */
export const Subject = z.object({ id: Id, description: Text, node: z.string().min(1), object3d: z.string().min(1).optional() });

/** Measured by the renderer, never by a model. */
export const ShotCheck = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("visible"), subject: Id, from: Frame, to: Frame }),
  z.object({ kind: z.literal("inside-frame"), subject: Id, from: Frame, to: Frame, margin: Unit.default(0) }),
  z.object({ kind: z.literal("position"), subject: Id, at: Frame, x: Unit, y: Unit, tolerance: Unit }),
  z.object({ kind: z.literal("size"), subject: Id, at: Frame, width: Unit.optional(), height: Unit.optional(), tolerance: Unit }),
  z.object({ kind: z.literal("in-front"), subject: Id, behind: Id, at: Frame }),
  z.object({ kind: z.literal("no-overlap"), subject: Id, other: Id, from: Frame, to: Frame }),
  /** Displacement over the range. */
  z.object({ kind: z.literal("moves"), subject: Id, from: Frame, to: Frame, dx: z.number(), dy: z.number(), tolerance: Unit }),
  /** No single-frame jump larger than this, over every frame of the range. */
  z.object({ kind: z.literal("max-step"), subject: Id, from: Frame, to: Frame, limit: Unit }),
  /** Angle between a 3D object's forward axis (+Z) and the direction to the camera: 0 faces it, 180 shows its back. */
  z.object({ kind: z.literal("facing"), subject: Id, at: Frame, degrees: z.number().min(0).max(180), tolerance: z.number().min(0).max(180) }),
]).and(z.object({ id: Id, severity: Severity }));

export const ShotContract = z.object({
  id: Id,
  scene: SceneId,
  /** Frames in the scene, end exclusive. */
  start: Frame,
  end: Frame,
  purpose: Text,
  subjects: z.array(Subject).max(20),
  /** What the audience must see: composition, camera, lighting, beats, transitions. */
  requirements: z.array(Requirement).min(1).max(40),
  checks: z.array(ShotCheck).max(60),
  /** Frames that must be looked at: beats, extrema, transitions. */
  keyframes: z.array(Frame).max(24),
  /** State shared with other shots. The same `key` in two shots must look the same unless `change` says otherwise. */
  continuity: z.array(z.object({ key: Id, state: Text, change: Text.optional() })).max(30),
  allowedDeviations: z.array(Text).max(20),
  forbidden: z.array(Requirement).max(20),
  references: z.array(Reference).max(10),
}).refine((shot) => shot.end > shot.start, { message: "end must be after start", path: ["end"] })
  // Every frame is measured and compared, so a shot has to stay a shot: 10 minutes at 30 fps.
  .refine((shot) => shot.end - shot.start <= 18_000 && shot.end <= 10_000_000, { message: "a shot is at most 18000 frames", path: ["end"] }).superRefine((shot, ctx) => {
  const subjects = new Set(shot.subjects.map(({ id }) => id));
  const inside = (from: number, to: number) => from >= shot.start && from < to && to <= shot.end;
  for (const [index, check] of shot.checks.entries()) {
    const issue = (message: string) => ctx.addIssue({ code: "custom", path: ["checks", index], message: `${check.id}: ${message}` });
    const frames = "at" in check ? inside(check.at, check.at + 1) : inside(check.from, check.to);
    if (!frames) issue(`frames must lie in the shot, ${shot.start} to ${shot.end} (end exclusive)`);
    for (const id of new Set([check.subject, "behind" in check ? check.behind : check.subject, "other" in check ? check.other : check.subject])) {
      if (!subjects.has(id)) issue(`"${id}" is not one of the shot's subjects`);
    }
  }
  for (const frame of shot.keyframes) if (!inside(frame, frame + 1)) ctx.addIssue({ code: "custom", path: ["keyframes"], message: `frame ${frame} is outside the shot` });
});

export type CreativeIntent = z.output<typeof CreativeIntent>;
export type ShotContract = z.output<typeof ShotContract>;
export type ShotCheck = z.output<typeof ShotCheck>;
export type Requirement = z.output<typeof Requirement>;
export type Reference = z.output<typeof Reference>;
export type Subject = z.output<typeof Subject>;
export type GateId = z.output<typeof GateId>;
export type GateStatus = z.output<typeof GateStatus>;
export type Severity = z.output<typeof Severity>;

// Main -> renderer (internal call `production_frames`, not in the catalog).

export type ProductionFramesRequest = {
  scene: string;
  /** Pictures to render, one PNG each. */
  frames: number[];
  /** Every frame of [from, to) is measured, without drawing where that is possible. */
  track: { from: number; to: number } | null;
  subjects: Subject[];
  height: number;
  /** Diagnostic pictures, for the frames asked for; those the scene cannot give are left out. */
  passes?: ("bounds" | "depth" | "normal" | "silhouette" | "wireframe")[];
};

/** Unclipped bounds: a subject half out of frame reports values outside 0..1. */
export type TrackPoint = {
  frame: number;
  /** Scheduled, not hidden, not transparent, and at least partly inside the canvas. Occlusion is `occluded`. */
  visible: boolean;
  x: number; y: number; width: number; height: number;
  opacity: number;
  /** Paint order, higher in front; for 3D subjects of one surface, nearness to the camera breaks the tie. */
  order: number;
  /** 3D only: distance to the camera, angle as in the `facing` check, share of sampled points hidden by other objects. */
  depth?: number; facing?: number; occluded?: number;
};

export type SubjectTrack = { subject: string; found: boolean; reason?: string; points: TrackPoint[] };

/** An image covering nearly the whole canvas at a requested frame; main compares its bytes with the references. */
export type FullFrameImage = { frame: number; node: string; assetPath: string; order: number; topmost: boolean; opacity: number };

export type ProductionFramesResult = {
  images: { frame: number; png: Uint8Array; pass?: string }[];
  width: number; height: number; fps: number;
  /** Frames in the workarea. */
  durationInFrames: number;
  issues: { code: string; severity: "error" | "warning"; message: string; node?: string }[];
  tracks: SubjectTrack[];
  fullFrameImages: FullFrameImage[];
  /** Share of pixels equal to the frame's most common colour, per picture: 1 is a blank frame. */
  uniformity: { frame: number; share: number }[];
  camera: { frame: number; matrix: number[] }[];
  /** With `track`: sha256 of every tracked frame drawn at least 180 px high, so a change between the sampled pictures shows. */
  frameHashes: { frame: number; hash: string }[];
  /** Pictures, video, audio, fonts and scripts the scene takes from the network: main cannot tell when they change. */
  remoteSources: string[];
};

/** Main -> renderer (`production_compare`): every frame of an encoded file against the same frame drawn from the source now on disk. */
export type ProductionCompareRequest = {
  path: string;
  /** In film order; `offset` is the file's frame at which the shot starts. */
  shots: { shot: string; scene: string; start: number; end: number; offset: number }[];
  height: number;
};
export type ProductionCompareResult = {
  /** Frames in the file, counted, not estimated. */
  videoFrames: number;
  /** One per frame of every shot; null when the file has no such frame. `frame` counts in the scene. */
  frames: { shot: string; frame: number; videoFrame: number; difference: PictureDifference | null }[];
};
/** Mean absolute channel difference, 0..1: of the whole picture, and of the worst of its 16 by 9 areas. */
export type PictureDifference = { mean: number; area: number };

/** Main -> renderer (`production_video_frames`): frames decoded from an encoded file main has hashed. */
export type ProductionVideoFramesRequest = { path: string; frames: number[]; height: number };
export type ProductionVideoFramesResult = { images: { frame: number; png: Uint8Array }[]; width: number; height: number; fps: number; durationSeconds: number; hasAudio: boolean };

// Main -> reviewer: a fresh session that sees contracts and pictures, never the author's words.

export type ReviewImage = { label: string; kind: "render" | "reference" | "anchor" | "diagnostic"; frame?: number; png: Uint8Array };
export type ReviewRequest = {
  intent: CreativeIntent;
  shot: ShotContract;
  /** Exactly these must each get one verdict. */
  requirements: Requirement[];
  images: ReviewImage[];
  /** Compact text: measured values and what they were expected to be. */
  measurements: string;
};

export const ReviewVerdict = z.object({
  requirementId: z.string(),
  verdict: z.enum(["pass", "fail", "uncertain"]),
  /** What is visibly there, in the reviewer's words. */
  observation: z.string().min(1).max(1000),
  frame: Frame.nullable(),
  region: z.object({ x: Unit, y: Unit, width: Unit, height: Unit }).nullable(),
  repair: z.string().max(1000).nullable(),
  confidence: Unit,
});
export const ReviewAnswer = z.object({ verdicts: z.array(ReviewVerdict), otherDefects: z.array(ReviewVerdict.omit({ requirementId: true, verdict: true }).extend({ severity: Severity })) });
export type ReviewVerdict = z.output<typeof ReviewVerdict>;
export type ReviewAnswer = z.output<typeof ReviewAnswer>;

/** Provider-reported tokens only. Cache and reasoning are diagnostic breakdowns, not extra tokens. */
export type TokenCounts = { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; reasoningOutputTokens?: number };
export type Usage = TokenCounts & {
  costUsd?: number;
  /** Some attempted work was interrupted or lacked counters; known figures are a subtotal. */
  partial?: boolean;
  byReviewer?: (TokenCounts & { harness: string; model: string; partial?: boolean })[];
};
export type ReviewOutcome =
  | { status: "reviewed"; reviewer: { id: string; model: string; version: string }; answer: ReviewAnswer; usage: Usage }
  /** `no-vision`, `unavailable`, `malformed` and `timeout` all leave the gate waiting for a person. */
  | { status: "failed"; reason: "no-vision" | "unavailable" | "malformed" | "timeout" | "canceled"; message: string; usage?: Usage };

export interface VisualReviewer {
  review(request: ReviewRequest, signal: AbortSignal): Promise<ReviewOutcome>;
}

// What main records and shows.

export const Defect = z.object({
  id: z.string(),
  requirementId: z.string().nullable(),
  severity: Severity,
  message: z.string(),
  frame: Frame.nullable(),
  region: ReviewVerdict.shape.region,
  measured: z.string().nullable(),
  expected: z.string().nullable(),
  repair: z.string().nullable(),
  /** Source stamps (`file:id`) to look at. */
  nodes: z.array(z.string()),
});

export const GateResult = z.object({
  gate: GateId,
  status: GateStatus,
  /** Why, always given for BLOCKED, STALE, NEEDS_HUMAN_REVIEW and NOT_APPLICABLE. */
  reason: z.string().nullable(),
  requirements: z.array(z.string()),
  evidence: z.array(z.string()),
  defects: z.array(Defect),
  confidence: Unit.nullable(),
  evaluator: z.object({ id: z.string(), version: z.string() }),
  sourceRevision: z.string(),
  createdAt: z.string(),
});

export const EvidenceKind = z.enum(["preview-frame", "diagnostic", "encoded-frame", "encoded-file"]);
export const EvidenceRecord = z.object({
  id: z.string(),
  kind: EvidenceKind,
  projectId: z.string(),
  scene: z.string(),
  shot: z.string().nullable(),
  renderJob: z.string(),
  /** sha256 over the project's source and asset files, equal before and after the render. */
  sourceRevision: z.string(),
  contractHash: z.string(),
  engineVersion: z.string(),
  frame: Frame.nullable(),
  timeSeconds: z.number().nullable(),
  width: z.int(),
  height: z.int(),
  settings: z.string(),
  camera: z.string().nullable(),
  contentHash: z.string(),
  capture: z.literal("app-renderer"),
  createdAt: z.string(),
});

export const ShotState = z.enum(["PLANNED", "BLOCKING", "PREVIEW_RENDER", "VISUAL_REVIEW", "MOTION_REVIEW", "REVISION", "APPROVED", "STALE", "BLOCKED", "NEEDS_HUMAN_REVIEW", "CANCELLED"]);
export const ProductionState = z.enum(["BRIEF", "PLAN_REVIEW", "SHOTS", "CONTINUITY_REVIEW", "FINAL_RENDER", "FINAL_REVIEW", "APPROVED", "BLOCKED", "NEEDS_HUMAN_REVIEW", "CANCELLED"]);

export type Defect = z.output<typeof Defect>;
export type GateResult = z.output<typeof GateResult>;
export type EvidenceKind = z.output<typeof EvidenceKind>;
export type EvidenceRecord = z.output<typeof EvidenceRecord>;
export type ShotState = z.output<typeof ShotState>;
export type ProductionState = z.output<typeof ProductionState>;

// What the editor shows a person. Main builds it; `stateHash` covers all of it.

export type ProductionPicture = { evidenceId: string; frame: number | null; timeSeconds: number | null; why: string | null };

export type ShotView = {
  id: string;
  contract: ShotContract;
  state: ShotState;
  retries: { used: number; budget: number };
  /** Pictures of the latest finished render, in frame order; null before the first. */
  render: { job: string; sourceRevision: string; createdAt: string; width: number; height: number; pictures: ProductionPicture[] } | null;
  /** The verdict on `render`; null while that render waits for one. */
  review: { gates: GateResult[]; reviewer: string | null; hold: string | null; createdAt: string } | null;
  /** Whether a person may decide now, and which way. */
  decisions: { approve: boolean; reject: boolean; grantRetries: boolean };
};

export type ProductionHistoryEntry = { at: string; kind: string; shot: string | null; text: string };

export type ProductionView = {
  id: string;
  state: ProductionState;
  intent: CreativeIntent;
  sourceRevision: string;
  shots: ShotView[];
  /** G6, G8 and G9 of the whole film, once judged. */
  gates: GateResult[];
  running: { kind: string; shot: string | null; startedAt: string } | null;
  interrupted: { kind: string; shot: string | null; startedAt: string }[];
  checkpoints: { id: string; shot: string | null; sourceRevision: string; createdAt: string }[];
  /** Newest first, at most 100. */
  history: ProductionHistoryEntry[];
  usage: Usage & { reviews: number; renders: number };
  /** The stored copy of the export under review, which is the file a final approval covers; readable as evidence. */
  final: { evidenceId: string; createdAt: string } | null;
  decisions: { approvePlan: boolean; approveFinal: boolean };
  /** What still stands between this film and readiness, in plain words; empty when it is ready. */
  missing: string[];
  stateHash: string;
};
