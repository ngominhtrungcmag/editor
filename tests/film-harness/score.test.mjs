// SPDX-License-Identifier: MPL-2.0
import { expect, it } from "vitest";
import { agreement, scoreRun } from "./score.mjs";

it("uses observed variants for pass rate and only repair attempts for repair rate", () => {
  const rows = [
    { observed: true, expected: true, repairSuccess: 1, iterations: 1, totalTimeMs: 10 },
    { observed: true, expected: false, iterations: 2, totalTimeMs: 20 },
    { observed: false, expected: true, repairSuccess: 0, iterations: 1, totalTimeMs: 30 },
    { observed: null, expected: false, error: "not reviewed" },
  ];
  expect(scoreRun(rows)).toMatchObject({
    rows: 4, measuredRows: 3, errors: 1, passRate: 1 / 3, falseApprovals: 1, falseRejections: 1,
    repairSuccess: 0.5, iterations: 4, totalTimeMs: 60, tokens: null, renderTimeMs: null,
  });
});

it("distinguishes unknown values from measured zero", () => {
  expect(scoreRun([])).toMatchObject({ passRate: null, tokens: null, renderTimeMs: null });
  expect(scoreRun([{ observed: false, expected: false, tokens: 0 }])).toMatchObject({ tokens: 0, repairSuccess: null });
});

it("does not credit the wrong failure gate or check", () => {
  expect(scoreRun([{ observed: false, expected: false, matched: false }])).toMatchObject({ passRate: 0, falseApprovals: 0 });
});

it("matches labels by fixture and variant and ignores missing observations", () => {
  const rows = [{ fixture: "a", variant: "wrong", observed: false }, { fixture: "a", variant: "correct", observed: null }];
  const labels = [{ fixture: "a", variant: "correct", approved: true }, { fixture: "a", variant: "wrong", approved: false }];
  expect(agreement(labels, rows)).toEqual({ pairs: 1, rate: 1 });
  expect(agreement([], rows)).toEqual({ pairs: 0, rate: null });
});
