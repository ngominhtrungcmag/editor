import { describe, expect, it } from "vitest";
import { createVoiceStudioSpeechClient, normalizeVoiceStudioTranscript } from "./speech";

describe("VoiceStudio speech adapter", () => {
  it("normalizes segments, speaker and word timing", () => {
    const result = normalizeVoiceStudioTranscript({ segments: [{ id: "a", text: "Hello world", start: 1, end: 2, speaker: "A", words: [{ text: "Hello", start: 1, end: 1.4 }, { text: "world", start: 1.5, end: 2 }] }] }, "en");
    expect(result.wordTiming).toBe("complete");
    expect(result.transcript.cues[0]).toMatchObject({ id: "a", startMs: 1000, endMs: 2000, speaker: "A" });
    expect(result.transcript.cues[0]?.words?.[0]).toMatchObject({ text: "Hello", startMs: 1000, endMs: 1400 });
  });

  it("keeps missing word timing explicit", () => {
    const result = normalizeVoiceStudioTranscript({ segments: [{ text: "No word timestamps", start: 0, end: 1 }] });
    expect(result.wordTiming).toBe("missing");
    expect(result.transcript.cues[0]?.words).toBeUndefined();
  });

  it("calls typed MCP methods and validates audio formats", async () => {
    const calls: string[] = [];
    const client = createVoiceStudioSpeechClient(async (method, args) => {
      calls.push(`${method}:${Object.keys(args).join(",")}`);
      if (method === "transcribe") return { segments: [] };
      if (method === "list_voices") return [{ id: "voice-a" }];
      return { mediaType: "audio/ogg", base64: Buffer.from("audio").toString("base64") };
    });
    await client.transcribe({ path: "/tmp/a.wav" });
    expect(await client.listVoices()).toEqual([{ id: "voice-a" }]);
    const asset = await client.generateSpeech({ text: "Hello", format: "audio/ogg" });
    expect(asset).toMatchObject({ mediaType: "audio/ogg", extension: "ogg" });
    expect(calls.map((entry) => entry.split(":")[0])).toEqual(["transcribe", "list_voices", "generate_speech"]);
  });

  it("rejects unsupported audio output", async () => {
    const client = createVoiceStudioSpeechClient(async () => ({ mediaType: "audio/mp3", base64: "YQ==" }));
    await expect(client.generateSpeech({ text: "Hello" })).rejects.toThrow(/unsupported audio format/);
  });
});
