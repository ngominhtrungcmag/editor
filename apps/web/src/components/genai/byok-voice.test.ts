/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { byokCatalog } from "@diffusionstudio/dapi";
import { describe, expect, it } from "vitest";

import { byokVoiceDefault, byokVoiceModels, byokVoiceOptions, byokVoiceSubmit } from "./byok-voice";

describe("byokVoiceModels", () => {
  it("lists only enabled text-to-speech providers, by catalog model id", () => {
    expect(byokVoiceModels(["fal", "apple", "google", "elevenlabs"]).map((m) => [m.provider, m.id])).toEqual([
      ["apple", "apple-speech"],
      ["google", "gemini-3.8-flash-tts"],
      ["elevenlabs", "eleven_multilingual_v2"],
    ]);
    expect(byokVoiceModels(["fal"])).toEqual([]);
  });

  it("reuses the Cloud entry for Gemini and describes the others", () => {
    const [google, eleven, apple] = byokVoiceModels(["google", "elevenlabs", "apple"]);
    expect(google).toMatchObject({ name: "Gemini 3.8 Flash TTS", icon: "large-google" });
    expect(eleven).toMatchObject({ name: "ElevenLabs Multilingual v2", icon: "large-elevenlabs" });
    expect(apple).toMatchObject({ name: "Apple Speech", description: "On this Mac, free. Pick a language." });
  });
});

describe("byokVoiceOptions", () => {
  it("lists Gemini voices that the catalog has, with their previews", () => {
    const options = byokVoiceOptions("google");
    expect(options.map((o) => o.value).sort()).toEqual([...byokCatalog.google.models[0].input.voice.values].sort());
    expect(options.every((o) => o.previewUrl)).toBe(true);
  });

  it("lists every catalog ElevenLabs name, with a plain entry for one the Cloud lacks", () => {
    const options = byokVoiceOptions("elevenlabs");
    expect(options.map((o) => o.label)).toEqual([...byokCatalog.elevenlabs.models[0].input.voice.values]);
    for (const option of options) expect(option.thumbnail).toBeTruthy();
  });

  it("lists Apple languages without a preview", () => {
    const options = byokVoiceOptions("apple");
    expect(options.map((o) => o.value)).toEqual([...byokCatalog.apple.models[0].input.voice.values]);
    expect(options.every((o) => !o.previewUrl && o.description === "Built-in voice" && o.thumbnail)).toBe(true);
  });
});

describe("voice default and submit", () => {
  it("defaults to the catalog's voice, as a menu value", () => {
    expect(byokVoiceDefault("google")).toBe("Kore");
    expect(byokVoiceDefault("apple")).toBe("en-US");
    expect(byokVoiceDefault("fal")).toBeUndefined();
    const george = byokVoiceOptions("elevenlabs").find((o) => o.value === byokVoiceDefault("elevenlabs"));
    expect(george?.label).toBe("George");
  });

  it("sends ElevenLabs the voice's name and the others the value", () => {
    for (const option of byokVoiceOptions("elevenlabs")) expect(byokVoiceSubmit("elevenlabs", option.value)).toBe(option.label);
    expect(byokVoiceSubmit("google", "Puck")).toBe("Puck");
    expect(byokVoiceSubmit("apple", "vi-VN")).toBe("vi-VN");
  });
});
