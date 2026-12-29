/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type {
  CreativeIntent,
  Defect,
  GateId,
  GateResult,
  GateStatus,
  PictureDifference,
  ProductionCompareRequest,
  ProductionCompareResult,
  ProductionFramesResult,
  ProductionVideoFramesResult,
  Requirement,
  ReviewOutcome,
  ShotCheck,
  ShotContract,
  ShotState,
  SubjectTrack,
  TrackPoint,
} from "@orbital/dapi";

export type ShotFacts = {
  intent: CreativeIntent;
  shot: ShotContract;
  frames: ProductionFramesResult;
  review: ReviewOutcome | null;
  sourceRevision: string;
  evidence: Record<number, string>;
  fullFrameHashes: Record<string, string>;
  knownPictures: Record<string, string>;
  createdAt: string;
};

export type ContinuityFacts = {
  keys: { key: string; shots: string[]; change?: string }[];
  review: ReviewOutcome | null;
  requirements: Requirement[];
  sourceRevision: string;
  createdAt: string;
};

export type FinalFacts = {
  intent: CreativeIntent;
  video: ProductionVideoFramesResult;
  differences: { shot: string; frame: number; value: PictureDifference | null }[];
  expectedFrames: number;
  /** The shots in film order, and every frame of them compared with the export, or why that failed. */
  shots: ProductionCompareRequest["shots"];
  comparison: ProductionCompareResult | string;
  sourceRevision: string;
  createdAt: string;
};

export type Attempt = { sourceRevision: string; defects: Defect[] };

const GATES: GateId[] = ["G0", "G1", "G2", "G3", "G4", "G5", "G7"];
const FRAME_CAP = 24;

/** How far off a picture may be and still be the same one: over the whole of it, and in its worst area. */
const LIMIT = { mean: 0.02, area: 0.04 };
/** Above 1 is another picture; missing or unmeasured is the worst there is. */
export const badness = (value: PictureDifference | null) =>
  value && unit(value.mean) && unit(value.area) ? Math.max(value.mean / LIMIT.mean, value.area / LIMIT.area) : Infinity;

export function requirementsFor(intent: CreativeIntent, shot: ShotContract): Requirement[] {
  const occurrences = new Map<string, number>();
  return [
    ...[...intent.mandatory, ...intent.prohibitions].map(requirement => ({ ...requirement, id: `intent:${requirement.id}` })),
    ...[...shot.requirements, ...shot.forbidden].map(requirement => ({ ...requirement, id: `shot:${requirement.id}` })),
  ].map(requirement => {
    const count = (occurrences.get(requirement.id) ?? 0) + 1;
    occurrences.set(requirement.id, count);
    return count === 1 ? requirement : { ...requirement, id: `${requirement.id}:${count}` };
  });
}

function range(check: ShotCheck): [number, number] {
  return "at" in check ? [check.at, check.at + 1] : [check.from, check.to];
}

export function mandatoryFrames(shot: ShotContract): Map<number, string> {
  const frames = new Map<number, string>();
  function add(frame: number, why: string) {
    if (Number.isSafeInteger(frame) && frame >= shot.start && frame < shot.end) {
      frames.set(frame, frames.has(frame) ? `${frames.get(frame)}; ${why}` : why);
    }
  }
  add(shot.start, "shot start");
  add(shot.end - 1, "shot end");
  for (const frame of shot.keyframes) add(frame, "keyframe");
  for (const check of shot.checks) {
    const [from, to] = range(check);
    add(from, `check ${check.id}`);
    if (to - 1 !== from) add(to - 1, `check ${check.id}`);
  }
  return frames;
}

export function planFrames(shot: ShotContract, tracks: SubjectTrack[], defects: Defect[]): { frame: number; why: string }[] {
  const selected = mandatoryFrames(shot);
  function add(frame: number, why: string) {
    if (!Number.isSafeInteger(frame) || frame < shot.start || frame >= shot.end) return;
    const previous = selected.get(frame);
    if (previous) selected.set(frame, `${previous}; ${why}`);
    else if (selected.size < FRAME_CAP) selected.set(frame, why);
  }
  if (selected.size >= FRAME_CAP) return [...selected].sort(([a], [b]) => a - b).map(([frame, why]) => ({ frame, why }));
  for (const defect of defects) {
    if (defect.frame === null) continue;
    add(defect.frame, `defect ${defect.id}`);
    add(defect.frame - 1, `before defect ${defect.id}`);
    add(defect.frame + 1, `after defect ${defect.id}`);
  }
  const motion: { before: number; after: number; step: number; subject: string }[] = [];
  const extrema: { frame: number; why: string }[] = [];
  for (const track of tracks) {
    if (!track.found) continue;
    const points = track.points.filter(point => point.frame >= shot.start && point.frame < shot.end && validPoint(point)).sort((a, b) => a.frame - b.frame);
    const first = points[0];
    if (!first) continue;
    let minX = first, maxX = first, minY = first, maxY = first;
    let largest: (typeof motion)[number] | undefined;
    for (const [index, point] of points.entries()) {
      if (point.x < minX.x) minX = point;
      if (point.x > maxX.x) maxX = point;
      if (point.y < minY.y) minY = point;
      if (point.y > maxY.y) maxY = point;
      const before = points[index - 1];
      if (before?.frame !== point.frame - 1) continue;
      const step = Math.hypot(point.x - before.x, point.y - before.y);
      if (step > (largest?.step ?? 0)) largest = { before: before.frame, after: point.frame, step, subject: track.subject };
    }
    if (largest) motion.push(largest);
    for (const [point, bound] of [[minX, "leftmost"], [maxX, "rightmost"], [minY, "highest"], [maxY, "lowest"]] as const) {
      extrema.push({ frame: point.frame, why: `${track.subject} ${bound}` });
    }
  }
  for (const item of motion.sort((a, b) => b.step - a.step || a.after - b.after)) {
    add(item.after, `${item.subject} largest motion step`);
    add(item.before, `before ${item.subject} largest motion step`);
  }
  for (const item of extrema) add(item.frame, item.why);
  while (selected.size >= 2 && selected.size < FRAME_CAP) {
    const frames = [...selected.keys()].sort((a, b) => a - b);
    let width = 1;
    let midpoint = -1;
    for (let index = 1; index < frames.length; index++) {
      const left = frames[index - 1]!;
      const gap = frames[index]! - left;
      if (gap <= width) continue;
      width = gap;
      midpoint = left + Math.floor(gap / 2);
    }
    if (midpoint < 0) break;
    add(midpoint, "uniform sample");
  }
  return [...selected.entries()].sort(([a], [b]) => a - b).map(([frame, why]) => ({ frame, why }));
}

function defect(id: string, requirementId: string | null, severity: Defect["severity"], message: string, frame: number | null = null, measured: string | null = null, expected: string | null = null, repair: string | null = null, region: Defect["region"] = null, nodes: string[] = []): Defect {
  return { id, requirementId, severity, message, frame, measured, expected, repair, region, nodes };
}

type Stamp = Pick<ShotFacts, "sourceRevision" | "createdAt">;
type Judgement = Pick<GateResult, "status" | "reason" | "defects" | "confidence">;

function gateResult(gate: GateId, facts: Stamp, judgement: Judgement, requirements: Requirement[] = [], evidence: string[] = []): GateResult {
  return {
    gate, ...judgement, requirements: requirements.map(item => item.id), evidence,
    evaluator: { id: "production-judge", version: "1" },
    sourceRevision: facts.sourceRevision, createdAt: facts.createdAt,
  };
}

function judgement(status: GateStatus, reason: string | null = null, defects: Defect[] = []): Judgement {
  return { status, reason, defects, confidence: null };
}

function fromReview(review: ReviewOutcome | null, requirements: Requirement[]): Judgement {
  if (!requirements.length) return judgement("NOT_APPLICABLE", "No visual requirements for this gate");
  if (!review || review.status === "failed") return judgement("NEEDS_HUMAN_REVIEW", review ? `Reviewer ${review.reason}: ${review.message}` : "No reviewer result");
  const defects: Defect[] = [];
  const confidence: number[] = [];
  const pending: string[] = [];
  for (const requirement of requirements) {
    const matches = review.answer.verdicts.filter(item => item.requirementId === requirement.id);
    const verdict = matches[0];
    if (!verdict || matches.length !== 1 || !unit(verdict.confidence)) {
      pending.push(`${requirement.id}: missing or invalid verdict`);
      continue;
    }
    confidence.push(verdict.confidence);
    if (verdict.verdict === "uncertain") pending.push(`${requirement.id}: reviewer was uncertain`);
    if (verdict.verdict === "fail") defects.push(defect(`requirement:${requirement.id}`, requirement.id, requirement.severity, verdict.observation, verdict.frame, verdict.observation, requirement.text, verdict.repair, verdict.region));
  }
  const result = defects.some(item => item.severity !== "minor") ? judgement("FAIL", null, defects)
    : pending.length ? judgement("NEEDS_HUMAN_REVIEW", pending.join("; "), defects)
    : judgement("PASS", null, defects);
  result.confidence = confidence.length ? Math.min(...confidence) : null;
  return result;
}

function unit(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function validPoint(point: TrackPoint): boolean {
  return Number.isSafeInteger(point.frame) && [point.x, point.y, point.width, point.height, point.order].every(Number.isFinite)
    && point.width >= 0 && point.height >= 0 && unit(point.opacity)
    && (point.facing === undefined || (Number.isFinite(point.facing) && point.facing >= 0 && point.facing <= 180))
    && (point.occluded === undefined || unit(point.occluded)) && (point.depth === undefined || Number.isFinite(point.depth));
}

function visible(point: TrackPoint): boolean {
  return point.visible && point.opacity > 0 && (point.occluded ?? 0) <= 0.5;
}

function bounds(point: TrackPoint) {
  return { left: point.x - point.width / 2, right: point.x + point.width / 2, top: point.y - point.height / 2, bottom: point.y + point.height / 2 };
}

function region(point: TrackPoint): Defect["region"] {
  const { left, right, top, bottom } = bounds(point);
  const clip = (value: number) => Math.max(0, Math.min(1, value));
  return { x: (clip(left) + clip(right)) / 2, y: (clip(top) + clip(bottom)) / 2, width: clip(right) - clip(left), height: clip(bottom) - clip(top) };
}

function numeric(value: number): string {
  return Number.isFinite(value) ? Number(value.toFixed(4)).toString() : "invalid";
}

function moveBy(dx: number, dy: number): string {
  const horizontal = dx === 0 ? "" : `${numeric(Math.abs(dx))} of the width to the ${dx < 0 ? "left" : "right"}`;
  const vertical = dy === 0 ? "" : `${numeric(Math.abs(dy))} of the height ${dy < 0 ? "up" : "down"}`;
  return `Move ${[horizontal, vertical].filter(Boolean).join(" and ")}`;
}

type MeasuredTrack = { track: SubjectTrack; points: Map<number, TrackPoint | null> };

function measureChecks(facts: ShotFacts): Map<GateId, { defects: Defect[]; blocked: string[]; count: number }> {
  const geometry = { defects: [] as Defect[], blocked: [] as string[], count: 0 };
  const motion = { defects: [] as Defect[], blocked: [] as string[], count: 0 };
  const subjects = new Map(facts.shot.subjects.map(subject => [subject.id, subject]));
  const tracks = new Map<string, MeasuredTrack>();
  for (const track of facts.frames.tracks) {
    const points = new Map<number, TrackPoint | null>();
    for (const point of track.points) points.set(point.frame, points.has(point.frame) || !validPoint(point) ? null : point);
    if (tracks.has(track.subject)) tracks.set(track.subject, { track, points: new Map() });
    else tracks.set(track.subject, { track, points });
  }
  const checkedSubjects = new Set<string>();
  for (const check of facts.shot.checks) {
    const result = check.kind === "moves" || check.kind === "max-step" ? motion : geometry;
    result.count++;
    const partner = "behind" in check ? check.behind : "other" in check ? check.other : undefined;
    checkedSubjects.add(check.subject);
    if (partner) checkedSubjects.add(partner);
    const subject = subjects.get(check.subject);
    const other = partner === undefined ? undefined : subjects.get(partner);
    const nodes = [subject?.node, other?.node].filter(node => node !== undefined);
    const [from, to] = range(check);
    const block = (message: string, frame: number | null, measured: string | null, expected: string, repair: string) => {
      result.blocked.push(message);
      result.defects.push(defect(`check:${check.id}`, null, check.severity, message, frame, measured, expected, repair, null, nodes));
    };
    if (!subject || (partner !== undefined && !other)) {
      block(`Check ${check.id} names unknown subject ${subject ? partner : check.subject}`, null, null, "A subject declared by this shot", "Correct the subject id in the plan");
      continue;
    }
    const finiteCheck = Object.values(check).every(value => typeof value !== "number" || Number.isFinite(value));
    const validRange = Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= facts.shot.start && to <= facts.shot.end && from < to;
    const hasTarget = (check.kind !== "max-step" || to - from >= 2) && (check.kind !== "size" || check.width !== undefined || check.height !== undefined);
    if (!finiteCheck || !validRange || !hasTarget) {
      block(`Check ${check.id} has invalid frames or an incomplete target`, null, `[${from}, ${to})`, `A valid target and range within [${facts.shot.start}, ${facts.shot.end})`, "Correct the check in the plan");
      continue;
    }
    const ownTrack = tracks.get(check.subject);
    const otherTrack = other && tracks.get(other.id);
    const sameSurface = subject.node === other?.node;
    const first = ownTrack?.points.get(from) ?? undefined;
    const blockedBefore = result.blocked.length;
    let firstFailure: Defect | undefined;
    let previous: TrackPoint | undefined;
    for (let frame = from; frame < to; frame++) {
      const point = ownTrack?.track.found && ownTrack.points.get(frame);
      const otherPoint = otherTrack?.track.found ? otherTrack.points.get(frame) : null;
      if (!point || (other && !otherPoint)) {
        const missing = point ? other!.id : subject.id;
        block(`Check ${check.id}: missing or invalid measurement for ${missing} at frame ${frame}`, frame, "Missing or invalid track point", "One valid track point per frame and subject", "Register the subject and render the full check range again");
        break;
      }
      if (check.kind === "facing" && point.facing === undefined) {
        block(`Check ${check.id}: missing facing angle`, frame, "Missing angle", "Facing angle between 0° and 180°", "Register the 3D subject and camera");
        break;
      }
      if (check.kind === "visible" && subject.object3d && point.occluded === undefined && visible(point)) {
        block(`Check ${check.id}: whether ${subject.id} is hidden behind something was not measured at frame ${frame}`, frame, "Occlusion unmeasured", "A measured share of the subject that is hidden", "Register the 3D subject so that its occlusion can be sampled, then render again");
        break;
      }
      if (!firstFailure) {
        const failure = compare(check, point, otherPoint ?? undefined, previous, first, to, sameSurface);
        if (failure) firstFailure = defect(`check:${check.id}`, null, check.severity, failure.message, frame, failure.measured, failure.expected, failure.repair, region(point), nodes);
      }
      previous = point;
    }
    if (firstFailure && result.blocked.length === blockedBefore) result.defects.push(firstFailure);
  }
  for (const subject of facts.shot.subjects) {
    if (checkedSubjects.has(subject.id)) continue;
    const measured = tracks.get(subject.id);
    if (!measured?.track.found || ![...measured.points.values()].some(point => point !== null)) {
      geometry.blocked.push(`Subject ${subject.id} has no valid track; register it and render the shot again`);
    }
  }
  return new Map([["G3", geometry], ["G5", motion]]);
}

type Comparison = Pick<Defect, "message" | "measured" | "expected" | "repair">;

function compare(check: ShotCheck, point: TrackPoint, other: TrackPoint | undefined, previous: TrackPoint | undefined, first: TrackPoint | undefined, to: number, sameSurface: boolean): Comparison | null {
  switch (check.kind) {
    case "visible":
      if (visible(point)) return null;
      return { message: "Subject is not visible", measured: `visible=${point.visible}, opacity=${numeric(point.opacity)}, occluded=${numeric(point.occluded ?? 0)}`, expected: "Visible with at most 50% occlusion", repair: "Show the subject or move the occluder until at least half the subject is visible" };
    case "inside-frame": {
      const { left, right, top, bottom } = bounds(point);
      if (left >= check.margin && top >= check.margin && right <= 1 - check.margin && bottom <= 1 - check.margin) return null;
      const dx = Math.max(0, check.margin - left) - Math.max(0, right - (1 - check.margin));
      const dy = Math.max(0, check.margin - top) - Math.max(0, bottom - (1 - check.margin));
      const available = 1 - 2 * check.margin;
      const repair = Math.max(point.width, point.height) > available
        ? `Reduce the larger dimension to at most ${numeric(available)} of the frame, then fit the subject within the margin`
        : moveBy(dx, dy);
      return { message: "Subject extends outside the frame margin", measured: `left=${numeric(left)}, top=${numeric(top)}, right=${numeric(right)}, bottom=${numeric(bottom)}`, expected: `All edges within ${numeric(check.margin)}..${numeric(1 - check.margin)}`, repair };
    }
    case "position": {
      const dx = check.x - point.x, dy = check.y - point.y;
      if (Math.abs(dx) <= check.tolerance && Math.abs(dy) <= check.tolerance) return null;
      return { message: "Subject is at the wrong position", measured: `x=${numeric(point.x)}, y=${numeric(point.y)}`, expected: `x=${numeric(check.x)}, y=${numeric(check.y)} ± ${numeric(check.tolerance)}`, repair: moveBy(dx, dy) };
    }
    case "size": {
      const changes: string[] = [];
      for (const axis of ["width", "height"] as const) {
        const target = check[axis];
        if (target === undefined) continue;
        const delta = target - point[axis];
        if (Math.abs(delta) > check.tolerance) changes.push(`${delta < 0 ? "decrease" : "increase"} ${axis} by ${numeric(Math.abs(delta))} of the frame ${axis}`);
      }
      if (!changes.length) return null;
      return { message: "Subject has the wrong size", measured: `width=${numeric(point.width)}, height=${numeric(point.height)}`, expected: `width=${check.width ?? "any"}, height=${check.height ?? "any"} ± ${numeric(check.tolerance)}`, repair: changes.join("; ") };
    }
    case "in-front": {
      const behind = other!;
      if (sameSurface && point.order === behind.order && point.depth !== undefined && behind.depth !== undefined) {
        if (point.depth < behind.depth) return null;
        return { message: `Subject is not in front of ${check.behind}`, measured: `depth=${numeric(point.depth)}, other=${numeric(behind.depth)}`, expected: `Depth below ${numeric(behind.depth)}`, repair: `Move the subject at least ${numeric(point.depth - behind.depth)} units toward the camera, then slightly closer` };
      }
      if (point.order > behind.order) return null;
      return { message: `Subject is not in front of ${check.behind}`, measured: `paint order=${point.order}`, expected: `Paint order above ${behind.order}`, repair: `Paint the subject after ${check.behind}` };
    }
    case "no-overlap": {
      const a = bounds(point), b = bounds(other!);
      const left = a.right - b.left, right = b.right - a.left, up = a.bottom - b.top, down = b.bottom - a.top;
      if (Math.min(left, right, up, down) <= 0) return null;
      const [dx, dy] = ([[-left, 0], [right, 0], [0, -up], [0, down]] as const).reduce((best, next) => Math.hypot(...next) < Math.hypot(...best) ? next : best);
      return { message: `Subjects overlap: ${check.subject} and ${check.other}`, measured: `overlap=${numeric(Math.min(left, right))} width, ${numeric(Math.min(up, down))} height`, expected: "No overlap", repair: moveBy(dx, dy) };
    }
    case "facing": {
      const delta = check.degrees - point.facing!;
      if (Math.abs(delta) <= check.tolerance) return null;
      return { message: "Subject faces the wrong direction", measured: `${numeric(point.facing!)}°`, expected: `${numeric(check.degrees)}° ± ${numeric(check.tolerance)}°`, repair: `Rotate ${numeric(Math.abs(delta))}° ${delta < 0 ? "toward" : "away from"} the camera` };
    }
    case "moves": {
      if (point.frame !== to - 1) return null;
      const dx = point.x - first!.x, dy = point.y - first!.y;
      if (Math.abs(dx - check.dx) <= check.tolerance && Math.abs(dy - check.dy) <= check.tolerance) return null;
      return { message: "Displacement is outside tolerance", measured: `dx=${numeric(dx)}, dy=${numeric(dy)}`, expected: `dx=${numeric(check.dx)}, dy=${numeric(check.dy)} ± ${numeric(check.tolerance)}`, repair: `${moveBy(check.dx - dx, check.dy - dy)} at the end of the move` };
    }
    case "max-step": {
      if (!previous) return null;
      const dx = point.x - previous.x, dy = point.y - previous.y;
      const step = Math.hypot(dx, dy);
      if (step <= check.limit) return null;
      const correction = check.limit / step - 1;
      return { message: "One frame jumps too far", measured: `step=${numeric(step)}`, expected: `Step at most ${numeric(check.limit)}`, repair: `${moveBy(dx * correction, dy * correction)} on this frame, or spread the jump over more frames` };
    }
  }
}

function rendererCheck(facts: ShotFacts): Judgement {
  const defects = facts.frames.issues.filter(issue => issue.severity === "error").map(issue =>
    defect(`renderer:${issue.code}:${issue.node ?? ""}`, null, "major", issue.message, null, null, null, "Fix the renderer error and rerender", null, issue.node ? [issue.node] : []));
  return defects.length ? judgement("FAIL", "Renderer reported errors", defects) : judgement("PASS");
}

function picturesCheck(facts: ShotFacts): Judgement {
  const { frames, shot, evidence } = facts;
  const pictures = new Map(frames.images.filter(image => image.pass === undefined).map(image => [image.frame, image.png]));
  const requested = new Set([...mandatoryFrames(shot).keys(), ...Object.keys(evidence).map(Number), ...pictures.keys(), ...frames.uniformity.map(item => item.frame)]);
  const uniformity = new Map(frames.uniformity.map(item => [item.frame, item.share]));
  const knownHashes = new Set(Object.values(facts.knownPictures).filter(Boolean));
  const explicitBlank = /^(?:(?:intentional(?:ly)?|allow|a|the) )*(?:blank|uniform|solid[- ]colou?r) (?:frames?|screens?)(?: (?:is|are) (?:allowed|permitted|acceptable))?[.!]?$/i;
  const allowedBlank = [...facts.intent.mandatory, ...shot.requirements].some(item => explicitBlank.test(item.text.trim()))
    || shot.allowedDeviations.some(text => explicitBlank.test(text.trim()));
  const defects: Defect[] = [];
  const otherImages = new Set<string>();
  let missing = !Number.isSafeInteger(shot.start) || !Number.isSafeInteger(shot.end) || shot.start < 0 || shot.start >= shot.end
    || !Number.isSafeInteger(frames.durationInFrames) || shot.end > frames.durationInFrames
    || ![frames.width, frames.height, frames.fps].every(value => Number.isFinite(value) && value > 0);
  let blank = false, overlay = false, covered = false;
  const remote = frames.remoteSources ?? [];
  if (remote.length) {
    missing = true;
    defects.push(defect("remote-sources", null, "major", `Taken from the network, so a change there goes unseen: ${remote.join(", ")}`, null, remote.join(", "), "Files inside the project", "Import each file into the project and use the imported copy"));
  }
  for (const frame of requested) {
    const png = pictures.get(frame);
    const share = uniformity.get(frame);
    if (!Number.isSafeInteger(frame) || frame < shot.start || frame >= shot.end || frame >= frames.durationInFrames || !png?.length || !evidence[frame]?.trim() || share === undefined || !unit(share)) {
      missing = true;
      defects.push(defect(`frame:${frame}`, null, "major", "Missing or invalid render picture, evidence id or blank-frame measurement", Number.isSafeInteger(frame) && frame >= 0 ? frame : null, "Incomplete render evidence", "A recorded picture and uniformity measurement for this frame", "Render this frame again and record its evidence"));
    } else if (share >= 0.995 && !allowedBlank) {
      blank = true;
      defects.push(defect(`blank:${frame}`, null, "minor", "Sample is nearly blank and requires visual confirmation", frame, `uniformity=${numeric(share)}`, "Intended image or an explicitly allowed blank frame", "Check whether the pictured blank frame is intentional; otherwise restore the missing content"));
    }
  }
  for (const image of frames.fullFrameImages) {
    const hash = Object.hasOwn(facts.fullFrameHashes, image.assetPath) ? facts.fullFrameHashes[image.assetPath] : undefined;
    if (!unit(image.opacity) || !Number.isFinite(image.order) || !pictures.get(image.frame)?.length || (image.topmost && image.opacity >= 0.98 && knownHashes.size > 0 && !hash)) {
      missing = true;
      defects.push(defect(`full-frame:${image.node}:${image.frame}`, null, "major", "Cannot verify a full-frame image", image.frame, null, "Valid opacity and an asset hash for comparison", "Measure the image and hash the exact asset before reviewing", null, [image.node]));
    } else if (image.opacity > 0 && hash && knownHashes.has(hash) && !image.topmost) {
      covered = true;
      defects.push(defect(`full-frame:${image.node}:${image.frame}`, null, "minor", "A known reference, storyboard or earlier render fills the frame under other elements", image.frame, image.assetPath, "Original scene pixels", "Check that the scene really draws the result over it", null, [image.node]));
    } else if (image.opacity > 0 && hash && knownHashes.has(hash)) {
      overlay = true;
      defects.push(defect(`full-frame:${image.node}:${image.frame}`, null, "critical", "A known reference, storyboard or earlier render covers the result", image.frame, image.assetPath, "Original scene pixels", "Remove the full-frame reference overlay", null, [image.node]));
    } else {
      otherImages.add(image.assetPath);
    }
  }
  const status = overlay ? "FAIL" : missing ? "BLOCKED" : blank || covered ? "NEEDS_HUMAN_REVIEW" : "PASS";
  const reason = [
    overlay ? "Known picture covers the result"
      : remote.length ? `Uses network sources, which cannot be checked for changes; import them into the project: ${remote.join(", ")}`
      : missing ? "Render evidence is incomplete"
      : covered ? "A known picture fills the frame under other elements; confirm the scene itself produces what is seen"
      : blank ? "A blank frame requires visual confirmation" : "",
    otherImages.size ? `Other full-frame images: ${[...otherImages].join(", ")}` : "",
  ].filter(Boolean).join("; ");
  return judgement(status, reason || null, defects);
}

export function judgeShot(facts: ShotFacts): GateResult[] {
  const requirements = requirementsFor(facts.intent, facts.shot);
  const evidence = [...new Set(Object.values(facts.evidence).filter(id => id.trim()))];
  const measurements = measureChecks(facts);
  return GATES.map(gate => {
    if (gate === "G1") return gateResult(gate, facts, rendererCheck(facts), [], evidence);
    if (gate === "G2") return gateResult(gate, facts, picturesCheck(facts), [], evidence);
    const assigned = requirements.filter(item => item.gate === gate);
    const result = fromReview(facts.review, assigned);
    const measured = measurements.get(gate);
    const other = gate === "G4" && facts.review?.status === "reviewed" ? facts.review.answer.otherDefects.map((item, index) =>
      defect(`visual:${item.frame ?? "none"}:${index}`, null, item.severity, item.observation, item.frame, null, null, item.repair, item.region)) : [];
    result.defects = [...(measured?.defects ?? []), ...result.defects, ...other];
    if (measured?.blocked.length) {
      result.status = "BLOCKED";
      result.reason = measured.blocked.join("; ");
    } else if (result.defects.some(item => item.severity !== "minor")) {
      result.status = "FAIL";
      result.reason = "One or more critical or major defects require revision";
    } else if (result.status === "NOT_APPLICABLE" && (measured?.count || other.length)) {
      result.status = "PASS";
      result.reason = null;
    }
    return gateResult(gate, facts, result, assigned, evidence);
  });
}

export function judgeContinuity(facts: ContinuityFacts): GateResult {
  const shared = facts.keys.filter(item => new Set(item.shots).size >= 2);
  let result = fromReview(facts.review, facts.requirements);
  if (!facts.requirements.length) result = shared.length
    ? judgement("NEEDS_HUMAN_REVIEW", `No verdicts for shared continuity keys: ${shared.map(item => item.key).join(", ")}`)
    : judgement("NOT_APPLICABLE", "No continuity requirements or keys shared across shots");
  return gateResult("G6", facts, result, facts.requirements);
}

export function judgeFinal(facts: FinalFacts): GateResult[] {
  const { intent: { delivery }, video } = facts;
  // Measured on H.264 at CRF 18 to 35: compression stays under 0.004 on the whole picture and 0.017 in the worst
  // area, while a stray 100x40 box moves the whole picture by 0.001 and its own area by 0.057 or more.
  const worst = new Map<string, FinalFacts["differences"][number]>();
  const consider = (item: FinalFacts["differences"][number]) => {
    const key = `${item.shot}:${item.frame}`;
    const previous = worst.get(key);
    if (badness(item.value) > (previous ? badness(previous.value) : 1)) worst.set(key, item);
  };
  facts.differences.forEach(consider);
  const { comparison } = facts;
  if (typeof comparison !== "string") {
    const at = new Map(comparison.frames.map(item => [`${item.shot}:${item.frame}:${item.videoFrame}`, item.difference]));
    for (const { shot, start, end, offset } of facts.shots) {
      for (let frame = start; frame < end; frame++) consider({ shot, frame, value: at.get(`${shot}:${frame}:${offset + frame - start}`) ?? null });
    }
  }
  const differences = [...worst.values()].sort((a, b) => badness(b.value) - badness(a.value) || 0).map(item =>
    defect(`difference:${item.shot}:${item.frame}`, null, "major", `Frame ${item.frame} of shot ${item.shot} differs from the final video`, item.frame, item.value === null ? "Missing" : `${numeric(item.value.mean)} overall, ${numeric(item.value.area)} in the worst area`, `Pixel difference at most ${LIMIT.mean} overall and ${LIMIT.area} in any area`, "Render the final video from the approved revision and match this frame"));
  if (typeof comparison !== "string" && comparison.videoFrames !== facts.expectedFrames) {
    differences.unshift(defect("delivery:frames", null, "major", "The final video's frame count differs from the shots'", null, `${comparison.videoFrames} frames`, `${facts.expectedFrames} frames`, "Export exactly the planned shots, back to back"));
  }
  differences.splice(20);
  const decoded = new Set(video.images.filter(image => image.png.length && Number.isSafeInteger(image.frame) && image.frame >= 0).map(image => image.frame));
  const g8 = typeof comparison === "string" ? judgement("BLOCKED", comparison, differences)
    : differences.length ? judgement("FAIL", "Final video does not match approved frames", differences)
    : !facts.differences.length || decoded.size < facts.differences.length ? judgement("BLOCKED", "Missing decoded approved frames for comparison")
    : judgement("PASS");
  const g9: Defect[] = [];
  if (video.width !== delivery.width || video.height !== delivery.height) {
    g9.push(defect("delivery:size", null, "major", "Final video dimensions do not match delivery", null, `${video.width}x${video.height}`, `${delivery.width}x${delivery.height}`, "Export at the contract dimensions"));
  }
  if (!Number.isFinite(video.fps) || video.fps <= 0 || Math.abs(video.fps - delivery.fps) > 0.01 + Number.EPSILON * delivery.fps) {
    g9.push(defect("delivery:fps", null, "major", "Final video frame rate does not match delivery", null, numeric(video.fps), numeric(delivery.fps), "Export at the contract frame rate"));
  }
  const targets = [facts.expectedFrames / delivery.fps, delivery.durationSeconds].filter(value => value !== undefined);
  const off = targets.find(target => !Number.isFinite(target) || target <= 0 || Math.abs(video.durationSeconds - target) > 1 / delivery.fps + Number.EPSILON * target);
  if (!Number.isFinite(video.durationSeconds) || video.durationSeconds <= 0 || off !== undefined) {
    g9.push(defect("delivery:duration", null, "major", "Final video duration is outside one frame of the shots' total or the requested duration", null, numeric(video.durationSeconds), targets.map(numeric).join(" and "), "Adjust the edit or export range to the expected duration"));
  }
  if (delivery.audio && !video.hasAudio) {
    g9.push(defect("delivery:audio", null, "major", "The contract asks for audio but the final video has none", null, "Absent", "Audio present", "Include the required audio track"));
  }
  return [gateResult("G8", facts, g8), gateResult("G9", facts, g9.length ? judgement("FAIL", "Final video does not match delivery settings", g9) : judgement("PASS"))];
}

export function shotState(gates: GateResult[]): ShotState {
  if (gates.some(gate => gate.status === "BLOCKED")) return "BLOCKED";
  if (gates.some(gate => gate.status === "STALE")) return "STALE";
  if (gates.some(gate => gate.status === "FAIL" || gate.defects.some(item => item.severity !== "minor"))) return "REVISION";
  if (gates.some(gate => gate.status === "NEEDS_HUMAN_REVIEW")) return "NEEDS_HUMAN_REVIEW";
  if (GATES.every(id => gates.some(gate => gate.gate === id)) && gates.every(gate => gate.status === "PASS" || (gate.status === "NOT_APPLICABLE" && gate.reason?.trim()))) return "APPROVED";
  return "BLOCKED";
}

export function stuck(attempts: Attempt[], budget: number): string | null {
  const last = attempts.at(-1);
  if (!last) return null;
  const blocking = (attempt: Attempt) => attempt.defects.filter(item => item.severity !== "minor");
  if (!blocking(last).length) return null;
  if (attempts.length >= budget) return `Retry budget exhausted (${budget})`;
  const [a, b, c] = attempts.slice(-3);
  if (!a || !b || !c) return null;
  const [first, second, third] = [blocking(a), blocking(b), blocking(c)];
  if (third.some(item => first.some(prior => prior.id === item.id) && second.some(prior => prior.id === item.id))) return "The same defect has remained for three attempts";
  if (a.sourceRevision === c.sourceRevision && a.sourceRevision !== b.sourceRevision) return "Oscillating between two source revisions";
  const magnitude = (items: Defect[]) => [items.filter(item => item.severity === "critical").length, items.length] as const;
  const improved = (before: Defect[], after: Defect[]) => {
    const [beforeCritical, beforeCount] = magnitude(before);
    const [afterCritical, afterCount] = magnitude(after);
    return afterCritical < beforeCritical || (afterCritical === beforeCritical && afterCount < beforeCount);
  };
  return !improved(first, second) && !improved(second, third) ? "No improvement over three attempts" : null;
}
