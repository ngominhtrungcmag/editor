/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import { atEffort, effortOptions, rememberEffort, withRememberedEffort } from "./effort";

import type { HarnessInfo } from "@diffusionstudio/agent-chat";

const CLAUDE: HarnessInfo = {
  id: "claude",
  label: "Claude Code",
  status: "ready",
  models: [
    { id: "opus", label: "Opus", efforts: ["low", "high", "xhigh"], defaultEffort: "high" },
    { id: "sonnet", label: "Sonnet", efforts: ["low", "medium"] },
    { id: "haiku", label: "Haiku" },
  ],
};
const model = (id: string) => CLAUDE.models.find((entry) => entry.id === id);

describe("effortOptions", () => {
  it("is empty, so the picker hides, when the model has no efforts", () => {
    expect(effortOptions(model("haiku"))).toEqual([]);
    expect(effortOptions(undefined)).toEqual([]);
  });

  it("lists Default and only that model's levels", () => {
    expect(effortOptions(model("opus"))).toEqual([
      { value: "", label: "Default (High)" },
      { value: "low", label: "Low" },
      { value: "high", label: "High" },
      { value: "xhigh", label: "Extra high" },
    ]);
    expect(effortOptions(model("sonnet")).map((option) => option.label)).toEqual(["Default", "Low", "Medium"]);
  });
});

describe("effort memory", () => {
  it("Default drops the earlier effort", () => {
    expect(atEffort({ harness: "claude", model: "opus", effort: "high" }, undefined)).toEqual({ harness: "claude", model: "opus" });
  });

  it("brings a model's effort back after switching away and back", () => {
    let memory = rememberEffort({}, atEffort({ harness: "claude", model: "opus" }, "xhigh"));
    expect(withRememberedEffort({ harness: "claude", model: "sonnet" }, memory, [CLAUDE])).toEqual({ harness: "claude", model: "sonnet" });
    memory = rememberEffort(memory, atEffort({ harness: "claude", model: "sonnet" }, "low"));
    expect(withRememberedEffort({ harness: "claude", model: "opus" }, memory, [CLAUDE])).toEqual({ harness: "claude", model: "opus", effort: "xhigh" });
    expect(withRememberedEffort({ harness: "claude", model: "sonnet" }, memory, [CLAUDE]).effort).toBe("low");
  });

  it("forgets on Default, and falls back to Default for a level the model no longer offers", () => {
    const memory = rememberEffort({ "claude/opus": "xhigh", "claude/sonnet": "max" }, { harness: "claude", model: "opus" });
    expect(memory).toEqual({ "claude/sonnet": "max" });
    expect(withRememberedEffort({ harness: "claude", model: "sonnet" }, memory, [CLAUDE])).toEqual({ harness: "claude", model: "sonnet" });
  });
});
