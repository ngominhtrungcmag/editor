import { describe, expect, it } from "vitest";
import {
  assertAiSourceRoute,
  assertNoCloudFallback,
  createAiJobMetadata,
  AiSourceRoutingError,
} from "./source";

describe("AI source contract", () => {
  it("allows only an explicit route to the selected source", () => {
    expect(() => assertAiSourceRoute("byok", "byok")).not.toThrow();
    expect(() => assertAiSourceRoute("voicestudio-local", "orbital-cloud")).toThrow(AiSourceRoutingError);
    expect(() => assertNoCloudFallback("byok", "orbital-cloud")).toThrow(AiSourceRoutingError);
    expect(() => assertNoCloudFallback("voicestudio-local", "byok")).not.toThrow();
  });

  it("creates redacted stable metadata without accepting credential fields", () => {
    const metadata = createAiJobMetadata({
      source: "orbital-cloud",
      provider: "orbital",
      model: "speech-v1",
      costType: "credits",
      fallbackReason: "explicit user selection",
    });
    expect(metadata).toEqual({
      source: "orbital-cloud",
      provider: "orbital",
      model: "speech-v1",
      costType: "credits",
      fallbackReason: "explicit user selection",
    });
    expect(() => createAiJobMetadata({
      source: "byok",
      provider: "google",
      model: "speech-v1",
      costType: "unavailable",
      key: "secret",
    } as never)).toThrow(/unsupported field/);
    expect(() => createAiJobMetadata({
      source: "orbital-cloud",
      provider: "orbital",
      model: "speech-v1",
      costType: "free",
    })).toThrow(/credits/);
  });
});

