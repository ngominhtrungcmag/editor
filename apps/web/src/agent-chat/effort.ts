/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Reasoning effort for the composer: the menu's options, and the level
// remembered per harness + model so switching models and back restores it.

import type { HarnessInfo, ModelRef } from "@diffusionstudio/agent-chat";

/** The effort last chosen per `harness/model`. */
export type EffortMemory = Record<string, string>;

const memoryKey = (ref: ModelRef): string => `${ref.harness}/${ref.model}`;

export const effortLabel = (effort: string): string => (effort === "xhigh" ? "Extra high" : effort[0]!.toUpperCase() + effort.slice(1));

/** The Effort menu: Default (value "") first, then the model's own levels; empty when the model has none. */
export function effortOptions(model: HarnessInfo["models"][number] | undefined): { value: string; label: string }[] {
  if (!model?.efforts?.length) return [];
  const fallback = model.defaultEffort ? `Default (${effortLabel(model.defaultEffort)})` : "Default";
  return [{ value: "", label: fallback }, ...model.efforts.map((value) => ({ value, label: effortLabel(value) }))];
}

/** The ref at an effort; undefined (Default) drops any earlier one. */
export function atEffort(ref: ModelRef, effort: string | undefined): ModelRef {
  return { harness: ref.harness, model: ref.model, ...(effort ? { effort } : {}) };
}

/** A picked model with the effort remembered for it; Default when the model no longer offers that level. */
export function withRememberedEffort(ref: ModelRef, memory: EffortMemory, harnesses: HarnessInfo[]): ModelRef {
  const effort = memory[memoryKey(ref)];
  const levels = harnesses.find((harness) => harness.id === ref.harness)?.models.find((model) => model.id === ref.model)?.efforts;
  return atEffort(ref, effort && levels?.includes(effort) ? effort : undefined);
}

/** The memory once `ref.effort` is chosen for its model; Default forgets the model's entry. */
export function rememberEffort(memory: EffortMemory, ref: ModelRef): EffortMemory {
  const next = { ...memory };
  if (ref.effort) next[memoryKey(ref)] = ref.effort;
  else delete next[memoryKey(ref)];
  return next;
}
