/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { TokenCounts, Usage } from "@orbital/dapi";
import type { ChatEvent, ModelRef } from "../protocol";

const fields = ["inputTokens", "outputTokens", "cachedInputTokens", "reasoningOutputTokens"] as const;
function add(to: TokenCounts, counts: TokenCounts) {
  for (const key of fields) {
    const value = counts[key];
    if (value !== undefined && Number.isSafeInteger(value) && value >= 0) to[key] = (to[key] ?? 0) + value;
  }
}
type Attempt = TokenCounts & { partial?: boolean; harness: string; model: string };

/** A ledger lives for one review (not one candidate). No prompt, media, price estimate or context-window gauge. */
export class ReviewUsage {
  private readonly attempts: Attempt[] = [];

  private readonly progress?: (usage: Usage) => void;
  constructor(progress?: (usage: Usage) => void) { this.progress = progress; }

  start({ harness, model }: ModelRef) {
    const attempt: Attempt = { harness, model, partial: true };
    this.attempts.push(attempt);
    let incomplete = false;
    return {
      report: (event: Extract<ChatEvent, { type: "usage" }>) => {
        if (event.reported === null) return;
        const { input, cached, output } = event.usage;
        const counts = event.reported ?? { inputTokens: input + cached, cachedInputTokens: cached, outputTokens: output };
        if (counts.inputTokens === undefined || counts.outputTokens === undefined) incomplete = true;
        add(attempt, counts);
        this.progress?.(this.snapshot()!);
      },
      finish: () => {
        if (!incomplete && attempt.inputTokens !== undefined && attempt.outputTokens !== undefined) delete attempt.partial;
      },
    };
  }

  snapshot(): Usage | undefined {
    if (!this.attempts.length) return undefined;
    const usage: Usage = {};
    const sources = new Map<string, Attempt>();
    for (const attempt of this.attempts) {
      const { harness, model } = attempt;
      const key = JSON.stringify([harness, model]);
      const source = sources.get(key) ?? { harness, model };
      add(source, attempt);
      add(usage, attempt);
      if (attempt.partial) { source.partial = true; usage.partial = true; }
      sources.set(key, source);
    }
    return { ...usage, byReviewer: [...sources.values()] };
  }
}
