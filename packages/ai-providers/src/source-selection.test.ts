import { describe, expect, it } from "vitest";
import { listProviderOptions, ProviderSelectionError, resolveProviderSelection, selectionMetadata } from "./source-selection";

describe("AI provider selection", () => {
  it("lists local and Cloud choices without credentials", () => {
    expect(listProviderOptions("transcribe", "voicestudio-local")[0]).toMatchObject({ provider: "voicestudio", costType: "free", requiresCredential: false });
    expect(listProviderOptions("speech", "orbital-cloud")[0]).toMatchObject({ provider: "orbital-cloud", costType: "credits", requiresCredential: false });
  });

  it("validates an explicit BYOK provider and model", () => {
    const selection = resolveProviderSelection({ source: "byok", capability: "speech", provider: "google", model: "gemini-3.8-flash-tts", costType: "unavailable" });
    expect(selection).toMatchObject({ source: "byok", provider: "google" });
    expect(selectionMetadata(selection)).not.toHaveProperty("key");
  });

  it("rejects invalid source crossings, Cloud fallback and credential fields", () => {
    expect(() => resolveProviderSelection({ source: "orbital-cloud", capability: "speech", provider: "orbital-cloud", model: "speech", costType: "credits", key: "secret" })).toThrow(ProviderSelectionError);
    expect(() => resolveProviderSelection({ source: "byok", capability: "speech", provider: "google", model: "nope", costType: "provider" })).toThrow(/model/);
    expect(() => resolveProviderSelection({ source: "voicestudio-local", capability: "transcribe", provider: "voicestudio", model: "transcribe", costType: "credits" })).toThrow(/VoiceStudio/);
  });

  it("returns no local or Cloud option for unsupported capabilities", () => {
    expect(listProviderOptions("image-generation", "voicestudio-local")).toEqual([]);
    expect(listProviderOptions("image-generation", "orbital-cloud")).toEqual([]);
    expect(() => listProviderOptions(" ", "byok")).toThrow(ProviderSelectionError);
  });

  it("accepts the local speech alias and rejects prototype or extra fields", () => {
    expect(resolveProviderSelection({
      source: "voicestudio-local",
      capability: "speech",
      provider: "voicestudio",
      model: "generate_speech",
      costType: "free",
    })).toMatchObject({ model: "generate_speech", costType: "free" });
    expect(() => resolveProviderSelection(Object.assign(Object.create(null), {
      source: "byok", capability: "speech", provider: "google", model: "gemini-3.8-flash-tts", costType: "provider",
    }))).toThrow(/plain object/);
    expect(() => resolveProviderSelection({
      source: "byok", capability: "speech", provider: "google", model: "gemini-3.8-flash-tts", costType: "provider", apiKey: "secret",
    })).toThrow(/unsupported field/);
  });
});
