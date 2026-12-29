/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { agentChatReview } from "../agent-chat";

import type { ModelRef } from "@orbital/agent-chat";
import type { ReviewOutcome, ReviewRequest, VisualReviewer } from "@orbital/dapi";

type ReviewerSetting = { harness?: ModelRef["harness"]; model?: string; effort?: string };

async function settingAt(userData: string): Promise<{ setting?: ModelRef; error?: string }> {
  let setting: ReviewerSetting;
  try {
    setting = JSON.parse(await readFile(join(userData, "production", "reviewer.json"), "utf8")) as ReviewerSetting;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { setting: undefined };
    throw error;
  }
  if (!setting.harness || !setting.model) return { error: "Reviewer setting is incomplete; choose a harness and model" };
  return { setting: { harness: setting.harness, model: setting.model, ...(setting.effort ? { effort: setting.effort } : {}) } };
}

export function createReviewer(userData: string): VisualReviewer {
  return {
    async review(request: ReviewRequest, signal: AbortSignal): Promise<ReviewOutcome> {
      let selected;
      try { selected = await settingAt(userData); }
      catch (error) { return { status: "failed", reason: "unavailable", message: `Reviewer setting could not be read: ${(error as Error).message.slice(0, 180)}` }; }
      if (selected.error) return { status: "failed", reason: "unavailable", message: selected.error };
      return agentChatReview(request, selected.setting, signal);
    },
  };
}
