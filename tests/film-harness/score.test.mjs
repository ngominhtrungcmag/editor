import { describe, expect, it } from "vitest";
import { agreement, scoreRun } from "./score.mjs";

describe("film harness scoring", () => {
  it("computes rates and defect totals from measured rows", () => {
    expect(scoreRun([
      { observed: true, expected: true, criticalDefectsDetected: 0, repairSuccess: 1, iterations: 1, totalTimeMs: 10 },
      { observed: true, expected: false, criticalDefectsDetected: 1, repairSuccess: 0, iterations: 2, totalTimeMs: 20 },
      { observed: false, expected: true, criticalDefectsDetected: 1, repairSuccess: 0, iterations: 1, totalTimeMs: 30 },
    ])).toMatchObject({ passRate: 1 / 3, falseApprovals: 1, falseRejections: 1, criticalDefectsDetected: 2, repairSuccess: 1 / 3, iterations: 4, totalTimeMs: 60 });
  });

  it("keeps metrics null when there is no data", () => {
    expect(scoreRun([{ observed: null, expected: true }])).toMatchObject({ passRate: null, tokens: null, renderTimeMs: null });
  });

  it("computes calibration agreement only for complete labels", () => {
    expect(agreement([true, false, true], [true, true, true])).toBeCloseTo(2 / 3);
    expect(agreement([], [])).toBeNull();
  });
});
