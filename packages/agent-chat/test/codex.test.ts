/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import { codexModels, turnStartParams } from "../src/host/codex";

describe("codexModels", () => {
  it("maps supportedReasoningEfforts and defaultReasoningEffort", () => {
    const { models, defaultModel } = codexModels([
      {
        id: "gpt-a",
        displayName: "GPT A",
        isDefault: true,
        supportedReasoningEfforts: [{ reasoningEffort: "low" }, {}, { reasoningEffort: "xhigh" }],
        defaultReasoningEffort: "low",
      },
      { id: "gpt-b", displayName: "GPT B", supportedReasoningEfforts: [] },
      { id: "gpt-hidden", hidden: true, supportedReasoningEfforts: [{ reasoningEffort: "low" }] },
    ]);
    expect(models).toEqual([
      { id: "gpt-a", label: "GPT A", efforts: ["low", "xhigh"], defaultEffort: "low" },
      { id: "gpt-b", label: "GPT B" },
    ]);
    expect(defaultModel).toBe("gpt-a");
  });

  it("defaults to high where offered, whatever Codex advertises", () => {
    const { models } = codexModels([
      { id: "gpt-astra", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }], defaultReasoningEffort: "low" },
    ]);
    expect(models[0]!.defaultEffort).toBe("high");
  });

  it("falls back to the static models, which have no efforts", () => {
    const { models } = codexModels([]);
    expect(models.length).toBeGreaterThan(0);
    for (const model of models) {
      expect(model).not.toHaveProperty("efforts");
      expect(model).not.toHaveProperty("defaultEffort");
    }
  });
});

describe("turnStartParams", () => {
  it("sends an explicit effort", () => {
    const params = turnStartParams("t1", "hi", { model: "gpt-a", effort: "xhigh", defaultEffort: "low" }, true);
    expect(params).toMatchObject({ threadId: "t1", model: "gpt-a", effort: "xhigh", sandboxPolicy: { type: "dangerFullAccess" } });
  });

  it("sends the advertised default for Default, so an earlier override does not stick", () => {
    expect(turnStartParams("t1", "hi", { model: "gpt-a", defaultEffort: "low" }, false).effort).toBe("low");
  });

  it("sends no effort when the model advertises none", () => {
    expect(turnStartParams("t1", "hi", { model: "gpt-static" }, false)).not.toHaveProperty("effort");
  });
});
