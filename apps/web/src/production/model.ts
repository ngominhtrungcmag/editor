/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the Film tab says about a ProductionView: words, order and places. No DOM.

import type { Defect, GateId, GateResult, GateStatus, ProductionState, ProductionView, ShotCheck, ShotState, ShotView, Usage } from "@orbital/dapi";

/** How a status looks; the words carry the meaning, the tone only picks the icon. */
export type Tone = "done" | "failed" | "waiting" | "person" | "idle";
export type Status = { label: string; tone: Tone };

export const PRODUCTION_STATUS: Record<ProductionState, Status> = {
  BRIEF: { label: "Writing the brief", tone: "idle" },
  PLAN_REVIEW: { label: "Plan waits for your approval", tone: "person" },
  SHOTS: { label: "Making shots", tone: "waiting" },
  CONTINUITY_REVIEW: { label: "Checking continuity", tone: "waiting" },
  FINAL_RENDER: { label: "Rendering the final film", tone: "waiting" },
  FINAL_REVIEW: { label: "Final film in review", tone: "waiting" },
  APPROVED: { label: "Approved", tone: "done" },
  BLOCKED: { label: "Blocked", tone: "failed" },
  NEEDS_HUMAN_REVIEW: { label: "Needs a person", tone: "person" },
  CANCELLED: { label: "Cancelled", tone: "idle" },
};

export const SHOT_STATUS: Record<ShotState, Status> = {
  PLANNED: { label: "Planned", tone: "idle" },
  BLOCKING: { label: "Being built", tone: "waiting" },
  PREVIEW_RENDER: { label: "Rendering preview", tone: "waiting" },
  VISUAL_REVIEW: { label: "Picture in review", tone: "waiting" },
  MOTION_REVIEW: { label: "Motion in review", tone: "waiting" },
  REVISION: { label: "Needs changes", tone: "failed" },
  APPROVED: { label: "Approved", tone: "done" },
  STALE: { label: "Out of date", tone: "waiting" },
  BLOCKED: { label: "Blocked", tone: "failed" },
  NEEDS_HUMAN_REVIEW: { label: "Needs a person", tone: "person" },
  CANCELLED: { label: "Cancelled", tone: "idle" },
};

export const GATE_STATUS: Record<GateStatus, Status> = {
  PASS: { label: "Passed", tone: "done" },
  FAIL: { label: "Failed", tone: "failed" },
  BLOCKED: { label: "Blocked", tone: "failed" },
  STALE: { label: "Out of date", tone: "waiting" },
  NEEDS_HUMAN_REVIEW: { label: "Needs a person", tone: "person" },
  NOT_APPLICABLE: { label: "Does not apply", tone: "idle" },
};

export const GATE_NAME: Record<GateId, string> = {
  G0: "Creative intent",
  G1: "Technical validity",
  G2: "Render integrity",
  G3: "Composition and camera",
  G4: "Art direction and style",
  G5: "Animation and timing",
  G6: "Continuity across shots",
  G7: "Audio and narrative sync",
  G8: "Final video",
  G9: "Delivery requirements",
};

/** A share of the frame's width or height, as a percentage. */
const percent = (value: number) => `${+(value * 100).toFixed(2)}%`;
/** Contract ranges exclude their end. */
export const frameRange = (from: number, to: number) => (to - from === 1 ? `frame ${from}` : `frames ${from} to ${to - 1}`);

/** The gate the app's own measurement of this check counts towards. */
export const checkGate = (check: ShotCheck): GateId => (check.kind === "moves" || check.kind === "max-step" ? "G5" : "G3");

const shift = (value: number, positive: string, negative: string) => `${percent(Math.abs(value))} ${value < 0 ? negative : positive}`;

/** What the app will measure, with every number it holds the shot to. */
export function checkText(check: ShotCheck): string {
  const who = `"${check.subject}"`;
  const when = "at" in check ? `At frame ${check.at}` : `Over ${frameRange(check.from, check.to)}`;
  switch (check.kind) {
    case "visible":
      return `${when}, ${who} is visible on every frame, with at most half of it hidden.`;
    case "inside-frame":
      return `${when}, ${who} stays wholly inside the frame${check.margin ? `, at least ${percent(check.margin)} from every edge` : ""}.`;
    case "position":
      return `${when}, the centre of ${who} is ${percent(check.x)} from the left and ${percent(check.y)} from the top, each within ${percent(check.tolerance)} of the frame.`;
    case "size": {
      const sides = [
        check.width === undefined ? null : `${percent(check.width)} of the frame's width`,
        check.height === undefined ? null : `${percent(check.height)} of the frame's height`,
      ].filter(Boolean);
      return `${when}, ${who} is ${sides.join(" and ") || "of no stated size"}, within ${percent(check.tolerance)} of the frame.`;
    }
    case "in-front":
      return `${when}, ${who} is in front of "${check.behind}".`;
    case "no-overlap":
      return `${when}, the box around ${who} never overlaps the box around "${check.other}".`;
    case "moves":
      return `${when}, ${who} moves ${shift(check.dx, "of the width right", "of the width left")} and ${shift(check.dy, "of the height down", "of the height up")}, each within ${percent(check.tolerance)} of the frame.`;
    case "max-step":
      return `${when}, ${who} never jumps more than ${percent(check.limit)} of the frame from one frame to the next.`;
    case "facing":
      return `${when}, ${who} is turned ${check.degrees}° away from the camera (0° faces it, 180° shows its back), within ${check.tolerance}°.`;
  }
}

/** Gates a decision would go ahead despite; those waiting for a person first, G6 before the rest. */
export function notPassed(gates: readonly GateResult[]): GateResult[] {
  const rank = (gate: GateResult) => (gate.status !== "NEEDS_HUMAN_REVIEW" ? 2 : gate.gate === "G6" ? 0 : 1);
  return gates.filter(({ status }) => status !== "PASS" && status !== "NOT_APPLICABLE").sort((a, b) => rank(a) - rank(b));
}

export function deliveryText(delivery: ProductionView["intent"]["delivery"]): string {
  const { width, height, fps, durationSeconds, audio } = delivery;
  return [`${width} × ${height}`, `${fps} fps`, durationSeconds === undefined ? null : `${durationSeconds} s`, audio ? "with audio" : "no audio"].filter(Boolean).join(", ");
}

/** "production_state" -> "Production state". */
export function words(value: string): string {
  const text = value.replace(/[_-]+/g, " ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Shots in the order they play: by scene, in order of first mention, then by start frame. */
export function sortShots(shots: readonly ShotView[]): ShotView[] {
  const scenes = [...new Set(shots.map(({ contract }) => contract.scene))];
  return [...shots].sort((a, b) => scenes.indexOf(a.contract.scene) - scenes.indexOf(b.contract.scene) || a.contract.start - b.contract.start);
}

/** A region's centre and size (0..1 of the frame) as CSS, clipped to the frame. */
export function regionStyle(region: NonNullable<Defect["region"]>): { left: string; top: string; width: string; height: string } {
  const span = (centre: number, size: number) => {
    const from = Math.max(0, centre - size / 2);
    const to = Math.min(1, centre + size / 2);
    return [`${+(from * 100).toFixed(3)}%`, `${+(Math.max(0, to - from) * 100).toFixed(3)}%`] as const;
  };
  const [left, width] = span(region.x, region.width);
  const [top, height] = span(region.y, region.height);
  return { left, top, width, height };
}

/** Where a defect is. Frames count from the scene's workarea start, as contracts do. */
export type Place = { scene: string | null; frame: number | null; nodes: string[] };

export function defectPlace(defect: Defect, shot: ShotView | null): Place | null {
  if (!shot) return defect.nodes.length ? { scene: null, frame: null, nodes: defect.nodes } : null;
  return { scene: shot.contract.scene, frame: defect.frame ?? shot.contract.start, nodes: defect.nodes };
}

/** The picture of `frame`, else the nearest one there is. */
export function nearestPicture<T extends { frame: number | null }>(pictures: readonly T[], frame: number | null): number {
  if (frame === null) return 0;
  let best = 0;
  const distance = (index: number) => Math.abs((pictures[index]?.frame ?? Infinity) - frame);
  for (let index = 1; index < pictures.length; index++) if (distance(index) < distance(best)) best = index;
  return best;
}

export function frameLabel(picture: { frame: number | null; timeSeconds: number | null }): string {
  const frame = picture.frame === null ? "Picture" : `Frame ${picture.frame}`;
  return picture.timeSeconds === null ? frame : `${frame} · ${picture.timeSeconds.toFixed(2)} s`;
}

/** Absent figures are "unknown", never zero. */
export function usageRows(usage: ProductionView["usage"]): [string, string][] {
  const count = (value: Usage["inputTokens"]) => value === undefined ? "unknown" : value.toLocaleString("en-US");
  const subtotal = (value: number | undefined) => count(value) + (value !== undefined && usage.partial ? " (reported subtotal)" : "");
  return [
    ["Reviews", count(usage.reviews)],
    ["Renders", count(usage.renders)],
    ["Input tokens", subtotal(usage.inputTokens)],
    ["Output tokens", subtotal(usage.outputTokens)],
    ...(usage.cachedInputTokens === undefined ? [] : [["Cached input (included)", subtotal(usage.cachedInputTokens)] as [string, string]]),
    ...(usage.reasoningOutputTokens === undefined ? [] : [["Reasoning output (reported)", subtotal(usage.reasoningOutputTokens)] as [string, string]]),
    ["Cost", usage.costUsd === undefined ? "unknown" : `$${usage.costUsd.toFixed(2)}${usage.partial ? " (reported subtotal)" : ""}`],
  ];
}
