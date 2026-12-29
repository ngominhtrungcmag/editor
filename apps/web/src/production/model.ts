/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the Film tab says about a ProductionView: words, order and places. No DOM.

import type { Defect, GateId, GateStatus, ProductionState, ProductionView, ShotState, ShotView, Usage } from "@orbital/dapi";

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
  return [
    ["Reviews", count(usage.reviews)],
    ["Renders", count(usage.renders)],
    ["Input tokens", count(usage.inputTokens)],
    ["Output tokens", count(usage.outputTokens)],
    ["Cost", usage.costUsd === undefined ? "unknown" : `$${usage.costUsd.toFixed(2)}`],
  ];
}
