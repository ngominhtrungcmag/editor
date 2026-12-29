/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from "vitest";
import { Defect as DefectSchema, ShotCheck as ShotCheckSchema } from "@orbital/dapi";
import { judgeContinuity, judgeFinal, judgeShot, planFrames, requirementsFor, shotState, stuck } from "./judge";

import type { CreativeIntent, Defect, GateId, ProductionFramesResult, Requirement, ReviewOutcome, ReviewVerdict, ShotCheck, ShotContract, TrackPoint } from "@orbital/dapi";
import type { FinalFacts, ShotFacts } from "./judge";

const stamp = { sourceRevision: "rev", createdAt: "2026-12-29T00:00:00Z" };
const requirement: Requirement = { id: "center", gate: "G3", severity: "major", text: "Dot is centered" };
const intent: CreativeIntent = {
  objective: "Test", audience: "viewer", narrative: "circle", direction: {}, palette: [], typography: [], mandatory: [],
  preferences: [], prohibitions: [], references: [], delivery: { width: 100, height: 100, fps: 10, audio: false },
};
const shot: ShotContract = {
  id: "shot", scene: "scene", start: 0, end: 4, purpose: "test",
  subjects: [{ id: "dot", description: "dot", node: "dot-node" }, { id: "other", description: "other", node: "other-node" }],
  requirements: [], checks: [], keyframes: [], continuity: [], allowedDeviations: [], forbidden: [], references: [],
};
const png = Uint8Array.of(1);
const point = (frame: number, fields: Partial<TrackPoint> = {}): TrackPoint => ({
  frame, visible: true, x: 0.5, y: 0.5, width: 0.2, height: 0.2, opacity: 1, order: 1, ...fields,
});
const samples = [0, 1, 2, 3];
const frames: ProductionFramesResult = {
  images: samples.map(frame => ({ frame, png })), width: 100, height: 100, fps: 10, durationInFrames: 4, issues: [],
  tracks: [
    { subject: "dot", found: true, points: samples.map(frame => point(frame)) },
    { subject: "other", found: true, points: samples.map(frame => point(frame, { x: 0.15, order: 0 })) },
  ],
  fullFrameImages: [], uniformity: samples.map(frame => ({ frame, share: 0.5 })), camera: [], frameHashes: [], remoteSources: [],
};
const facts = (changes: Partial<ShotFacts> = {}): ShotFacts => ({
  ...stamp, intent, shot, frames, review: null, evidence: { 0: "e0", 1: "e1", 2: "e2", 3: "e3" }, fullFrameHashes: {}, knownPictures: {}, ...changes,
});
const defect = (id: string, frame: number | null = null): Defect => ({
  id, requirementId: null, severity: "major", message: id, frame, measured: null, expected: null, repair: null, region: null, nodes: [],
});
const verdict = (requirementId: string, outcome: ReviewVerdict["verdict"], confidence = 0.9): ReviewVerdict => ({
  requirementId, verdict: outcome, observation: "Visible red dot", frame: 0, region: null, repair: null, confidence,
});
const review = (...verdicts: ReviewVerdict[]): Extract<ReviewOutcome, { status: "reviewed" }> => ({
  status: "reviewed", reviewer: { id: "test", model: "test", version: "1" }, usage: {}, answer: { verdicts, otherDefects: [] },
});
const gate = (id: GateId, changes: Partial<ShotFacts> = {}) => judgeShot(facts(changes)).find(item => item.gate === id)!;

it("prefixes all requirement groups and keeps colliding ids unique", () => {
  const result = requirementsFor({ ...intent, mandatory: [requirement], prohibitions: [requirement] }, { ...shot, requirements: [requirement], forbidden: [requirement] });
  expect(result.map(item => item.id)).toEqual(["intent:center", "intent:center:2", "shot:center", "shot:center:2"]);
});

it("preserves all mandatory frames at and above the cap", () => {
  const keyframes = Array.from({ length: 24 }, (_, index) => index + 1);
  const checks: ShotCheck[] = [{ kind: "position", id: "at", subject: "dot", at: 39, x: 0.5, y: 0.5, tolerance: 0, severity: "major" }];
  expect(planFrames({ ...shot, end: 50, keyframes, checks }, [], [defect("x", 32)]).map(item => item.frame)).toEqual([0, ...keyframes, 39, 49]);
});

it("samples both sides of the largest step, motion extrema, defect neighbours and uniform gaps", () => {
  const points = [point(2, { x: 0.2 }), point(3, { x: 0.9 }), point(4, { x: 0.8, y: 0.2 }), point(5, { x: 0.7, y: 0.7 })];
  const plan = planFrames({ ...shot, end: 200 }, [{ subject: "dot", found: true, points }], [defect("jump", 85)]);
  expect(plan).toHaveLength(24);
  expect(plan).toEqual(expect.arrayContaining([
    { frame: 2, why: expect.stringContaining("before dot largest motion step") }, { frame: 3, why: expect.stringContaining("dot largest motion step") },
    { frame: 4, why: "dot highest" }, { frame: 5, why: "dot lowest" }, { frame: 84, why: "before defect jump" },
    { frame: 85, why: "defect jump" }, { frame: 86, why: "after defect jump" },
  ]));
  expect(plan.some(item => item.frame > 150 && item.why === "uniform sample")).toBe(true);
});

const checks: { check: ShotCheck; id: "G3" | "G5"; passing?: Partial<TrackPoint>; failing: Partial<TrackPoint>; badFrame?: number }[] = [
  { check: { id: "p", kind: "position", subject: "dot", at: 1, x: 0.5, y: 0.5, tolerance: 0.01, severity: "major" }, id: "G3", failing: { x: 0.82 } },
  { check: { id: "s", kind: "size", subject: "dot", at: 1, width: 0.2, tolerance: 0.01, severity: "major" }, id: "G3", failing: { width: 0.3 } },
  { check: { id: "v", kind: "visible", subject: "dot", from: 0, to: 4, severity: "major" }, id: "G3", failing: { occluded: 0.51 }, badFrame: 2 },
  { check: { id: "i", kind: "inside-frame", subject: "dot", from: 0, to: 4, margin: 0, severity: "major" }, id: "G3", failing: { x: 0 }, badFrame: 2 },
  { check: { id: "f", kind: "in-front", subject: "dot", behind: "other", at: 1, severity: "major" }, id: "G3", failing: { order: -1 } },
  { check: { id: "o", kind: "no-overlap", subject: "dot", other: "other", from: 0, to: 4, severity: "major" }, id: "G3", failing: { x: 0.21 }, badFrame: 2 },
  { check: { id: "a", kind: "facing", subject: "dot", at: 1, degrees: 0, tolerance: 5, severity: "major" }, id: "G3", passing: { facing: 4 }, failing: { facing: 180 } },
  { check: { id: "m", kind: "moves", subject: "dot", from: 0, to: 4, dx: 0.2, dy: 0, tolerance: 0.01, severity: "major" }, id: "G5", passing: { x: 0.7 }, failing: { x: 0.5 }, badFrame: 3 },
  { check: { id: "j", kind: "max-step", subject: "dot", from: 0, to: 4, limit: 0.1, severity: "major" }, id: "G5", failing: { x: 0.9 }, badFrame: 2 },
];

it.each(checks)("$check.kind measures passing and failing tracks", ({ check, id, passing, failing, badFrame = 1 }) => {
  const evaluate = (change?: Partial<TrackPoint>) => gate(id, {
    shot: { ...shot, checks: [check] },
    frames: { ...frames, tracks: [{ subject: "dot", found: true, points: samples.map(frame => point(frame, frame === badFrame ? change : {})) }, frames.tracks[1]!] },
  });
  expect(evaluate(passing).status).toBe("PASS");
  const result = evaluate(failing);
  expect(result.status).toBe("FAIL");
  expect(result.defects).toHaveLength(1);
  expect(result.defects[0]).toMatchObject({ id: `check:${check.id}`, frame: badFrame, region: expect.any(Object), measured: expect.any(String), expected: expect.any(String), repair: expect.any(String) });
  expect(DefectSchema.safeParse(result.defects[0]).success).toBe(true);
});

it.each([
  { tracks: [], frame: 0 },
  { tracks: [{ subject: "dot", found: false, points: samples.map(frame => point(frame)) }], frame: 0 },
  { tracks: [{ subject: "dot", found: true, points: [point(0), point(2), point(3)] }], frame: 1 },
  { tracks: [{ subject: "dot", found: true, points: samples.map(frame => point(frame, { x: frame === 1 ? NaN : 0.5 })) }], frame: 1 },
])("blocks missing/invalid tracks at frame $frame", ({ tracks, frame }) => {
  const check = checks.find(item => item.check.kind === "visible")!.check;
  expect(gate("G3", { shot: { ...shot, checks: [check] }, frames: { ...frames, tracks } })).toMatchObject({ status: "BLOCKED", defects: [{ frame }] });
});

it("blocks unknown subjects, ranges outside the shot and out-of-range facing data", () => {
  const check = { id: "v", kind: "visible", subject: "dot", from: 0, to: 4, severity: "major" } as const;
  for (const invalid of [{ ...check, subject: "missing" }, { ...check, to: 5 }]) {
    expect(gate("G3", { shot: { ...shot, checks: [invalid] } })).toMatchObject({ status: "BLOCKED", reason: expect.any(String), defects: [{ repair: expect.stringMatching(/correct/i) }] });
  }
  const facing = { id: "a", kind: "facing", subject: "dot", at: 1, degrees: 10, tolerance: 10, severity: "major" } as const;
  expect(ShotCheckSchema.safeParse({ ...facing, degrees: 350 }).success).toBe(false);
  const tracks = [{ subject: "dot", found: true, points: [point(1, { facing: 350 })] }];
  expect(gate("G3", { shot: { ...shot, checks: [facing] }, frames: { ...frames, tracks } }).status).toBe("BLOCKED");
});

it("a failed measurement wins over a review pass; a review fail wins over a good measurement", () => {
  const check = { id: "p", kind: "position", subject: "dot", at: 1, x: 0.82, y: 0.5, tolerance: 0.01, severity: "major" } as const;
  const planned = { ...shot, requirements: [requirement], checks: [check] };
  const failedMeasure = gate("G3", { shot: planned, review: review(verdict("shot:center", "pass")) });
  expect(failedMeasure).toMatchObject({ status: "FAIL", defects: [{ repair: "Move 0.32 of the width to the right" }] });
  const failedReview = gate("G3", { shot: { ...planned, checks: [{ ...check, x: 0.5 }] }, review: review(verdict("shot:center", "fail")) });
  expect(failedReview).toMatchObject({ status: "FAIL", defects: [{ id: "requirement:shot:center" }] });
});

it.each(["G0", "G3", "G4", "G5", "G7"] as const)("%s waits for omitted, uncertain or unavailable review; retains minor failures", id => {
  const planned = { ...shot, requirements: [{ ...requirement, gate: id, severity: "minor" as const }, { ...requirement, id: "second", gate: id }] };
  for (const outcome of [null, { status: "failed", reason: "timeout", message: "deadline" } as const, review(verdict("shot:center", "uncertain"), verdict("shot:second", "pass")), review(verdict("shot:center", "pass"))]) {
    expect(gate(id, { shot: planned, review: outcome })).toMatchObject({ status: "NEEDS_HUMAN_REVIEW", reason: expect.any(String) });
  }
  expect(gate(id, { shot: planned, review: review(verdict("shot:center", "fail", 0.4), verdict("shot:second", "pass")) })).toMatchObject({ status: "PASS", confidence: 0.4, defects: [{ severity: "minor" }] });
});

it("G4 records other critical, major and minor visual defects", () => {
  const outcome = review();
  const { observation, frame, region, repair, confidence } = verdict("x", "fail");
  outcome.answer.otherDefects = (["critical", "major", "minor"] as const).map(severity => ({ observation, frame, region, repair, confidence, severity }));
  const checked = gate("G4", { review: outcome });
  expect(checked.status).toBe("FAIL");
  expect(checked.defects.map(item => item.severity)).toEqual(["critical", "major", "minor"]);
});

it("G1 fails renderer errors and ignores warnings", () => {
  const warning = { code: "note", message: "note", severity: "warning" as const };
  expect(gate("G1", { frames: { ...frames, issues: [warning] } }).status).toBe("PASS");
  expect(gate("G1", { frames: { ...frames, issues: [{ ...warning, severity: "error" }] } }).status).toBe("FAIL");
});

it("G2 requires original pictures and an evidence id for mandatory and extra samples", () => {
  expect(gate("G2").status).toBe("PASS");
  const diagnostic = frames.images.map(image => image.frame === 1 ? { ...image, pass: "bounds" } : image);
  for (const change of [{ evidence: { 0: "e0", 3: "e3" } }, { frames: { ...frames, images: diagnostic } }, { frames: { ...frames, uniformity: [] } }]) {
    expect(gate("G2", change).status).toBe("BLOCKED");
  }
});

it("blocks an unregistered declared subject even without a check", () => {
  expect(gate("G3", { frames: { ...frames, tracks: [] } })).toMatchObject({ status: "BLOCKED", reason: expect.stringContaining("dot has no valid track") });
});

it("does not let an early minor defect hide a missing point later in a check", () => {
  const check = { id: "v", kind: "visible", subject: "dot", from: 0, to: 4, severity: "minor" } as const;
  const tracks = [{ subject: "dot", found: true, points: [point(0, { visible: false }), point(2), point(3)] }, frames.tracks[1]!];
  expect(gate("G3", { shot: { ...shot, checks: [check] }, frames: { ...frames, tracks } })).toMatchObject({ status: "BLOCKED", defects: [{ frame: 1 }] });
});

it("G2 flags blank frames unless explicitly allowed and reports full-frame image provenance", () => {
  const blank = { ...frames, uniformity: [{ frame: 0, share: 0.995 }, ...frames.uniformity.slice(1)] };
  expect(gate("G2", { frames: blank }).status).toBe("NEEDS_HUMAN_REVIEW");
  expect(gate("G2", { frames: blank, shot: { ...shot, allowedDeviations: ["A blank frame is allowed"] } }).status).toBe("PASS");
  expect(gate("G2", { frames: blank, shot: { ...shot, requirements: [{ ...requirement, text: "A blank frame" }] } }).status).toBe("PASS");
  const fullFrameImages = [{ frame: 1, node: "ref", assetPath: "copy.png", order: 2, topmost: true, opacity: 0.98 }];
  const factsWithImage = { frames: { ...frames, fullFrameImages }, fullFrameHashes: { "copy.png": "same-hash" } };
  expect(gate("G2", factsWithImage)).toMatchObject({ status: "PASS", reason: expect.stringContaining("copy.png") });
  expect(gate("G2", { ...factsWithImage, knownPictures: { "original.png": "same-hash" } })).toMatchObject({ status: "FAIL", defects: [{ severity: "critical", frame: 1 }] });
});

it("G6 distinguishes an unshared key from a missing verdict or continuity defect", () => {
  const keys = [{ key: "style", shots: ["a", "b"] }];
  const base = { ...stamp, keys, requirements: [requirement], review: null };
  expect(judgeContinuity({ ...base, keys: [{ key: "style", shots: ["a"] }], requirements: [] }).status).toBe("NOT_APPLICABLE");
  expect(judgeContinuity({ ...base, requirements: [] }).status).toBe("NEEDS_HUMAN_REVIEW");
  expect(judgeContinuity(base).status).toBe("NEEDS_HUMAN_REVIEW");
  expect(judgeContinuity({ ...base, review: review(verdict(requirement.id, "fail")) }).status).toBe("FAIL");
  expect(judgeContinuity({ ...base, review: review(verdict(requirement.id, "pass")) }).status).toBe("PASS");
});

const final: FinalFacts = {
  ...stamp, intent: { ...intent, delivery: { ...intent.delivery, audio: true } }, expectedFrames: 20,
  video: { images: [{ frame: 0, png }], width: 100, height: 100, fps: 10.01, durationSeconds: 2.1, hasAudio: true },
  differences: [{ shot: "a", frame: 0, value: { mean: 0.02, area: 0.04 } }],
  shots: [{ shot: "a", scene: "scene", start: 0, end: 20, offset: 0 }],
  comparison: { videoFrames: 20, frames: Array.from({ length: 20 }, (_, frame) => ({ shot: "a", frame, videoFrame: frame, difference: { mean: 0, area: 0 } })) },
};
it.each([null, { mean: 0.02001, area: 0.02001 }, { mean: 0.001, area: 0.0401 }, { mean: NaN, area: 0 }])("G8 fails a missing or excessive difference (%j)", value => {
  expect(judgeFinal(final)[0]!.status).toBe("PASS");
  expect(judgeFinal({ ...final, differences: [{ shot: "a", frame: 0, value }] })[0]!.status).toBe("FAIL");
  expect(judgeFinal({ ...final, differences: [] })[0]!.status).toBe("BLOCKED");
});
it.each([{ width: 99 }, { height: 99 }, { fps: 10.0101 }, { fps: NaN }, { durationSeconds: 2.1001 }, { hasAudio: false }])("G9 checks size, FPS, duration, and audio: %j", video => {
  expect(judgeFinal(final)[1]!.status).toBe("PASS");
  expect(judgeFinal({ ...final, video: { ...final.video, ...video } })[1]!.status).toBe("FAIL");
});

it("only approves a complete set of passing or justified inapplicable gates", () => {
  const results = judgeShot(facts());
  expect(shotState(results)).toBe("APPROVED");
  expect(shotState([])).toBe("BLOCKED");
  expect(shotState(results.map(item => item.status === "NOT_APPLICABLE" ? { ...item, reason: null } : item))).toBe("BLOCKED");
  expect(shotState(results.map(item => item.gate === "G1" ? { ...item, defects: [defect("bad")] } : item))).toBe("REVISION");
});

it("stops at retry budget, one persistent defect, oscillation A-B-A, and no improvement", () => {
  const attempt = (sourceRevision: string, ...ids: string[]) => ({ sourceRevision, defects: ids.map(id => defect(id)) });
  const a = attempt("A", "a"), b = attempt("B", "b");
  expect(stuck([a], 1)).toMatch(/budget/i);
  expect(stuck([a, attempt("B", "a", "b"), attempt("C", "a", "c")], 10)).toMatch(/same defect/i);
  expect(stuck([a, b, a], 10)).toMatch(/oscillating/i);
  expect(stuck([a, b, attempt("C", "c")], 10)).toMatch(/no improvement/i);
  expect(stuck([attempt("A", "a", "d"), b, attempt("C", "c")], 10)).toBeNull();
  expect(stuck([a, attempt("B")], 2)).toBeNull();
});

it("G2 blocks network sources and holds or fails a known picture by where it is painted", () => {
  const g2 = (changes: Partial<ShotFacts>) => judgeShot(facts(changes)).find(gate => gate.gate === "G2")!;
  const remote = g2({ frames: { ...frames, remoteSources: ["https://example.test/a.png"] } });
  expect(remote).toMatchObject({ status: "BLOCKED", reason: expect.stringContaining("https://example.test/a.png") });
  expect(remote.reason).toMatch(/import/i);
  const cover = (topmost: boolean, opacity: number) => g2({ frames: { ...frames, fullFrameImages: [{ frame: 1, node: "n", assetPath: "a.png", order: 1, topmost, opacity }] },
    fullFrameHashes: { "a.png": "hash" }, knownPictures: { ref: "hash" } });
  expect(cover(true, 0.9).status).toBe("FAIL");
  expect(cover(false, 1)).toMatchObject({ status: "NEEDS_HUMAN_REVIEW", reason: expect.stringContaining("under other elements") });
});

it("blocks a 3D visibility check whose occlusion was not measured", () => {
  const solid: ShotContract = { ...shot, subjects: [{ id: "dot", description: "dot", node: "dot-node", object3d: "ball" }, shot.subjects[1]!],
    checks: [{ id: "seen", kind: "visible", subject: "dot", from: 0, to: 4, severity: "major" }] };
  const gate = (occluded?: number) => judgeShot(facts({ shot: solid, frames: { ...frames, tracks: [
    { subject: "dot", found: true, points: samples.map(frame => point(frame, occluded === undefined ? {} : { occluded })) }, frames.tracks[1]!] } })).find(item => item.gate === "G3")!;
  expect(gate()).toMatchObject({ status: "BLOCKED", reason: expect.stringContaining("not measured") });
  expect(gate(0).status).toBe("PASS");
});

it("G8 judges every frame of the film, worst first, and BLOCKS when they cannot be compared", () => {
  const g8 = (comparison: FinalFacts["comparison"]) => judgeFinal({ ...final, comparison })[0]!;
  const whole = final.comparison as Exclude<FinalFacts["comparison"], string>;
  const changed = whole.frames.map(item => ({ ...item, difference: item.frame === 7 ? null : { mean: item.frame / 100, area: 0 } }));
  const failed = g8({ videoFrames: 20, frames: changed });
  expect(failed.status).toBe("FAIL");
  expect(failed.defects).toHaveLength(17);
  expect(failed.defects.slice(0, 2)).toMatchObject([{ frame: 7, message: "Frame 7 of shot a differs from the final video" }, { frame: 19 }]);
  expect(g8({ videoFrames: 20, frames: whole.frames.map(item => ({ ...item, difference: null })) }).defects).toHaveLength(20);
  expect(g8({ videoFrames: 20, frames: whole.frames.slice(1) }).defects).toMatchObject([{ frame: 0 }]);
  expect(g8({ ...whole, videoFrames: 21 })).toMatchObject({ status: "FAIL", defects: [{ id: "delivery:frames" }] });
  expect(g8("renderer gone")).toMatchObject({ status: "BLOCKED", reason: "renderer gone" });
});

it("G9 also requires the duration the shots add up to", () => {
  const facts9: FinalFacts = { ...final, expectedFrames: 21, intent: { ...final.intent, delivery: { ...final.intent.delivery, durationSeconds: 2 } },
    video: { ...final.video, durationSeconds: 1.9 } };
  expect(judgeFinal(facts9)[1]!.status).toBe("FAIL");
});
