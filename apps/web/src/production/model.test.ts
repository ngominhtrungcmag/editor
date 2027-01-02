/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { checkGate, checkText, defectPlace, frameLabel, nearestPicture, notPassed, regionStyle, sortShots, usageRows, words } from "./model";

import type { Defect, GateResult, ShotCheck, ShotView } from "@orbital/dapi";

const shot = (id: string, scene: string, start: number) => ({ id, contract: { scene, start } }) as ShotView;
const defect = { frame: null, nodes: ["index.tsx:title"] } as unknown as Defect;

describe("production model", () => {
  it("orders shots by scene, then start", () => {
    const shots = [shot("c", "one", 60), shot("b", "two", 0), shot("a", "one", 0)];
    expect(sortShots(shots).map(({ id }) => id)).toEqual(["a", "c", "b"]);
  });

  it("turns a centred region into a clipped box", () => {
    expect(regionStyle({ x: 0.5, y: 0.5, width: 0.2, height: 0.1 })).toEqual({ left: "40%", top: "45%", width: "20%", height: "10%" });
    expect(regionStyle({ x: 0, y: 1, width: 0.4, height: 0.4 })).toEqual({ left: "0%", top: "80%", width: "20%", height: "20%" });
  });

  it("places a defect in its shot, at the shot's start when it names no frame", () => {
    expect(defectPlace(defect, shot("a", "one", 30))).toEqual({ scene: "one", frame: 30, nodes: ["index.tsx:title"] });
    expect(defectPlace({ ...defect, frame: 42 }, shot("a", "one", 30))?.frame).toBe(42);
    expect(defectPlace(defect, null)).toEqual({ scene: null, frame: null, nodes: ["index.tsx:title"] });
    expect(defectPlace({ ...defect, nodes: [] }, null)).toBeNull();
  });

  it("picks the nearest picture of a frame", () => {
    const pictures = [{ frame: 0 }, { frame: 10 }, { frame: 30 }];
    expect(nearestPicture(pictures, 12)).toBe(1);
    expect(nearestPicture(pictures, null)).toBe(0);
  });

  it("says unknown, not zero, for absent usage", () => {
    expect(usageRows({ reviews: 0, renders: 2 })).toEqual([["Reviews", "0"], ["Renders", "2"], ["Input tokens", "unknown"], ["Output tokens", "unknown"], ["Cost", "unknown"]]);
    expect(usageRows({ reviews: 2, renders: 1, inputTokens: 12, partial: true }).slice(2)).toEqual([["Input tokens", "12 (reported subtotal)"], ["Output tokens", "unknown"], ["Cost", "unknown"]]);
    expect(usageRows({ reviews: 1, renders: 1, inputTokens: 1500, costUsd: 0 }).slice(2)).toEqual([["Input tokens", "1,500"], ["Output tokens", "unknown"], ["Cost", "$0.00"]]);
  });

  it("words every check kind with its subject, frames, numbers and tolerance", () => {
    const base = { id: "c", severity: "major", subject: "card" } as const;
    const range = { ...base, from: 0, to: 60 };
    const at = { ...base, at: 25 };
    // A Record, so a new kind does not compile until it has words here.
    const cases: Record<ShotCheck["kind"], [ShotCheck, string]> = {
      visible: [{ ...range, kind: "visible" }, 'Over frames 0 to 59, "card" is visible on every frame, with at most half of it hidden.'],
      "inside-frame": [{ ...range, kind: "inside-frame", margin: 0.05 }, 'Over frames 0 to 59, "card" stays wholly inside the frame, at least 5% from every edge.'],
      position: [{ ...at, kind: "position", x: 0.5, y: 0.225, tolerance: 0.05 }, 'At frame 25, the centre of "card" is 50% from the left and 22.5% from the top, each within 5% of the frame.'],
      size: [{ ...at, kind: "size", width: 0.25, height: 0.1, tolerance: 0.02 }, `At frame 25, "card" is 25% of the frame's width and 10% of the frame's height, within 2% of the frame.`],
      "in-front": [{ ...at, kind: "in-front", behind: "logo" }, 'At frame 25, "card" is in front of "logo".'],
      "no-overlap": [{ ...range, kind: "no-overlap", other: "logo" }, 'Over frames 0 to 59, the box around "card" never overlaps the box around "logo".'],
      moves: [{ ...range, kind: "moves", dx: -0.3, dy: 0.1, tolerance: 0.05 }, 'Over frames 0 to 59, "card" moves 30% of the width left and 10% of the height down, each within 5% of the frame.'],
      "max-step": [{ ...range, to: 1, kind: "max-step", limit: 0.08 }, 'Over frame 0, "card" never jumps more than 8% of the frame from one frame to the next.'],
      facing: [{ ...at, kind: "facing", degrees: 0, tolerance: 15 }, 'At frame 25, "card" is turned 0° away from the camera (0° faces it, 180° shows its back), within 15°.'],
    };
    for (const [check, text] of Object.values(cases)) expect(checkText(check)).toBe(text);
    expect(checkText({ ...range, kind: "inside-frame", margin: 0 })).toBe('Over frames 0 to 59, "card" stays wholly inside the frame.');
    expect(checkGate(cases.moves[0])).toBe("G5");
    expect(checkGate(cases.position[0])).toBe("G3");
  });

  it("lists the gates not passed, the continuity one that waits for a person first", () => {
    const gate = (id: string, status: string) => ({ gate: id, status }) as GateResult;
    const gates = [gate("G8", "FAIL"), gate("G9", "PASS"), gate("G4", "NEEDS_HUMAN_REVIEW"), gate("G6", "NEEDS_HUMAN_REVIEW"), gate("G5", "NOT_APPLICABLE")];
    expect(notPassed(gates).map((item) => item.gate)).toEqual(["G6", "G4", "G8"]);
  });

  it("formats labels", () => {
    expect(words("production_state")).toBe("Production state");
    expect(frameLabel({ frame: 12, timeSeconds: 0.4 })).toBe("Frame 12 · 0.40 s");
  });
});
