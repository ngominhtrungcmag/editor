/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { agentChatReview } from "../agent-chat";

import type { ModelRef } from "@orbital/agent-chat";
import type { ReviewOutcome, ReviewRequest, VisualReviewer } from "@orbital/dapi";

type ReviewerSetting = { harness?: ModelRef["harness"]; model?: string; effort?: string };

async function settingAt(userData: string): Promise<ModelRef | undefined> {
  let setting: ReviewerSetting;
  try {
    setting = JSON.parse(await readFile(join(userData, "production", "reviewer.json"), "utf8")) as ReviewerSetting;
  } catch {
    return undefined;
  }
  if (!setting.harness || !setting.model) return undefined;
  return { harness: setting.harness, model: setting.model, ...(setting.effort ? { effort: setting.effort } : {}) };
}

export function createReviewer(userData: string): VisualReviewer {
  return {
    async review(request: ReviewRequest, signal: AbortSignal): Promise<ReviewOutcome> {
      return agentChatReview(request, await settingAt(userData), signal);
    },
  };
}
