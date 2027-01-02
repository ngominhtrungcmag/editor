/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { LOCAL_ASR_MODEL_CATALOG } from "../../../../desktop/src/local-asr-models";
import { RECOMMENDED_MODEL_ID, formatModelProgress, formatModelSize, groupModels, localSpeechSwitch, modelRowAction } from "./local-speech-state";

import type { LocalAsrModelState } from "@desktop-host/main-channels";

const available: LocalAsrModelState = {
  id: "large-v3-turbo-q5", label: "Large v3 Turbo (compact)", description: "Close to the best accuracy in a smaller file.",
  bytes: 574041195, status: "available", received: 0, selected: false,
};
const installed: LocalAsrModelState = { ...available, status: "installed", received: available.bytes };

describe("Local speech controls", () => {
  it.each([
    [available, null, "install"],
    [{ ...available, error: "Checksum mismatch" }, null, "retry"],
    [{ ...available, status: "downloading", received: 231_000_000 }, null, "download"],
    [{ ...available, status: "verifying", received: available.bytes }, null, "verify"],
    [installed, null, "use"],
    [{ ...installed, selected: true }, null, "selected"],
    [{ ...installed, selected: true }, "/custom.bin", "manage"],
  ] as const)("shows the %s row as %s %s", (model, override, action) => {
    expect(modelRowAction(model, override)).toBe(action);
  });

  it.each([
    [0, "0 MB"], [231_000_000, "231 MB"], [574041195, "574 MB"],
    [1_000_000_000, "1.0 GB"], [1624555275, "1.6 GB"], [3095033483, "3.1 GB"],
  ])("formats %i bytes in decimal units as %s", (bytes, label) => {
    expect(formatModelSize(bytes)).toBe(label);
  });

  it("keeps the recommended id in the catalog", () => {
    expect(LOCAL_ASR_MODEL_CATALOG.map(([id]) => id)).toContain(RECOMMENDED_MODEL_ID);
  });

  it("groups installed models apart and puts the recommended download first", () => {
    const tiny = { ...available, id: "tiny" };
    const base = { ...installed, id: "base" };
    const busy = { ...available, status: "downloading" as const };
    const groups = groupModels([tiny, base, busy]);
    expect(groups.installed.map((model) => model.id)).toEqual(["base"]);
    expect(groups.available.map((model) => model.id)).toEqual([RECOMMENDED_MODEL_ID, "tiny"]);
  });

  it("uses the same units for received and total bytes", () => {
    expect(formatModelProgress(231_000_000, 574_041_195)).toBe("231 of 574 MB");
    expect(formatModelProgress(231_000_000, 1_624_555_275)).toBe("0.2 of 1.6 GB");
  });

  it("blocks enabling while loading without claiming the engine is missing", () => {
    expect(localSpeechSwitch(false, false)).toMatchObject({ disabled: true, description: expect.stringContaining("No audio is uploaded") });
  });

  it("blocks enabling with no model or helper but always allows disabling", () => {
    const empty = { helperReady: true, override: null, overrideReady: false, models: [available] };
    const noEngine = { ...empty, helperReady: false, models: [installed] };
    expect(localSpeechSwitch(false, false, empty)).toMatchObject({ disabled: true, description: "Install a model below first." });
    expect(localSpeechSwitch(false, false, noEngine)).toMatchObject({ disabled: true, description: expect.stringContaining("does not include") });
    expect(localSpeechSwitch(true, false, empty).disabled).toBe(false);
    expect(localSpeechSwitch(true, false, noEngine).disabled).toBe(false);
    expect(localSpeechSwitch(true, false).disabled).toBe(false);
  });

  it("enables the switch when a model can run and locks it only while saving", () => {
    const withModel = { helperReady: true, override: null, overrideReady: false, models: [installed] };
    expect(localSpeechSwitch(false, false, withModel).disabled).toBe(false);
    expect(localSpeechSwitch(false, false, { ...withModel, override: "/custom.bin", overrideReady: true, models: [] }).disabled).toBe(false);
    const invalid = { ...withModel, override: "/missing.bin", overrideReady: false };
    expect(localSpeechSwitch(false, false, invalid).disabled).toBe(true);
    expect(localSpeechSwitch(true, false, invalid).disabled).toBe(false);
    expect(localSpeechSwitch(true, true, withModel).disabled).toBe(true);
  });
});
