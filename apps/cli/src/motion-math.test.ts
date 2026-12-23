import { describe, expect, it } from "vitest";
import {
  barHeight,
  chartMaximum,
  fitTitleLayout,
  interpolateExact,
  progressAt,
  snappyOut,
  staggeredProgress,
  validateBarValues,
} from "../../../docs/blocks/motion-math";

function denseBezierSample(xTarget: number): number {
  let closestY = 0;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (let step = 0; step <= 100_000; step += 1) {
    const t = step / 100_000;
    const x = 3 * (1 - t) * t ** 2 * 0.4 + t ** 3;
    const y = 3 * (1 - t) ** 2 * t * 0.6 + 3 * (1 - t) * t ** 2 + t ** 3;
    const distance = Math.abs(x - xTarget);
    if (distance < closestDistance) {
      closestDistance = distance;
      closestY = y;
    }
  }
  return closestY;
}

describe("motion block timing and layout maths", () => {
  it("matches the snappyOut cubic-bezier sample, stays monotonic, and reaches both endpoints", () => {
    expect(snappyOut(0)).toBe(0);
    expect(snappyOut(1)).toBe(1);
    expect(snappyOut(0.286)).toBeCloseTo(denseBezierSample(0.286), 3);

    let previous = 0;
    for (let step = 1; step <= 100; step += 1) {
      const current = snappyOut(step / 100);
      expect(current).toBeGreaterThanOrEqual(previous);
      previous = current;
    }
  });

  it("reaches and holds the exact final count before a normal clip ends", () => {
    const progress = progressAt(3.9, 0, 4, 1.4);
    expect(progress).toBe(1);
    expect(interpolateExact(0, 428, progress)).toBe(428);
  });

  it("finishes a short clip before its end and leaves a final hold", () => {
    const progress = progressAt(0.79, 0, 0.8, 1.4);
    expect(progress).toBe(1);
    expect(interpolateExact(10, 12, progress)).toBe(12);
  });

  it("makes bars proportional, handles zero and empty data, and staggers items", () => {
    expect(barHeight(50, 100, 400, 1)).toBe(200);
    expect(barHeight(0, 100, 400, 1)).toBe(0);
    expect(chartMaximum([])).toBe(1);
    expect(staggeredProgress(0, 0, 4, 1, 4, 1.2)).toBe(0);
    expect(staggeredProgress(0.1, 0, 4, 0, 4, 1.2)).toBeGreaterThan(
      staggeredProgress(0.1, 0, 4, 3, 4, 1.2),
    );
  });

  it("rejects negative values instead of silently changing their meaning", () => {
    expect(() => validateBarValues([{ label: "loss", value: -1 }])).toThrow(/non-negative/);
    expect(() => chartMaximum([{ value: 1 }], -1)).toThrow(/non-negative/);
  });

  it("fits long title copy inside the supplied box", () => {
    const layout = fitTitleLayout(
      ["This is a deliberately long title that must stay inside the frame"],
      836,
      1100,
      96,
    );
    expect(layout.lines.length).toBeGreaterThan(1);
    expect(layout.lines.every((line) => line.length * layout.fontSize * 0.55 <= 836)).toBe(true);
    expect(layout.lines.length * layout.lineHeight).toBeLessThanOrEqual(1100);
  });
});
