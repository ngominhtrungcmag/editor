/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from "vitest";
import { ReviewUsage } from "../src/host/review-usage";

it("keeps known provider fields from an interrupted candidate and equal legitimate requests distinct", () => {
  const meter = new ReviewUsage();
  expect(meter.snapshot()).toBeUndefined();
  const interrupted = meter.start({ harness: "pi", model: "first" });
  interrupted.report({ type: "usage", usage: { context: 1000, input: 0, cached: 0, output: 9 }, reported: { outputTokens: 9 } });
  for (let index = 0; index < 2; index++) {
    const attempt = meter.start({ harness: "codex", model: "second" });
    attempt.report({ type: "usage", usage: { context: 8, input: 4, cached: 1, output: 3 },
      reported: { inputTokens: 5, cachedInputTokens: 1, outputTokens: 3, reasoningOutputTokens: 2 } });
    attempt.finish();
  }
  expect(meter.snapshot()).toEqual({
    inputTokens: 10, cachedInputTokens: 2, outputTokens: 15, reasoningOutputTokens: 4, partial: true,
    byReviewer: [
      { harness: "pi", model: "first", outputTokens: 9, partial: true },
      { harness: "codex", model: "second", inputTokens: 10, cachedInputTokens: 2, outputTokens: 6, reasoningOutputTokens: 4 },
    ],
  });
});
