import { describe, expect, it } from "vitest";
import { normalizeVoiceStudioTranscript } from "./speech";
import { runSemanticListen, SemanticListenError } from "./semantic-listen";

const transcript = normalizeVoiceStudioTranscript({ segments: [{ text: "Hello world", start: 1, end: 2, speaker: "A", words: [{ text: "Hello", start: 1, end: 1.4 }, { text: "world", start: 1.5, end: 2 }] }] });
const transcribe = async () => transcript;

describe("semantic listen", () => {
  it("transcribes first and returns timestamped evidence", async () => {
    const calls: unknown[] = [];
    const result = await runSemanticListen(
      { path: "/tmp/audio.wav", question: "Who speaks?", source: "voicestudio-local", provider: "voicestudio-llm" },
      async (path) => { calls.push(["transcribe", path]); return transcript; },
      async (input) => { calls.push(["llm", input]); return { answer: "Speaker A", evidence: [{ start: 1, end: 2, speaker: "A", quote: "Hello world" }] }; },
    );
    expect(calls[0]).toEqual(["transcribe", "/tmp/audio.wav"]);
    expect(result).toMatchObject({ answer: "Speaker A", evidenceStatus: "present", source: "voicestudio-local" });
    expect(result.evidence[0]).toMatchObject({ startMs: 1000, endMs: 2000 });
  });

  it("reports explicitly when the LLM supplies no evidence", async () => {
    const result = await runSemanticListen(
      { path: "/tmp/audio.wav", question: "Summarize", source: "byok", provider: "openai" },
      transcribe,
      async (input) => { expect(input.rawAudioPath).toBeUndefined(); return { answer: "A greeting" }; },
    );
    expect(result.evidence).toEqual([]);
    expect(result.evidenceStatus).toBe("none");
  });

  it("allows raw audio only when explicitly requested and blocks Cloud fallback", async () => {
    let received: { rawAudioPath?: string } | undefined;
    await expect(runSemanticListen(
      { path: "/tmp/audio.wav", question: "Quote", source: "byok", provider: "openai", rawAudio: true },
      transcribe,
      async (input) => { received = input; return "quoted"; },
    )).resolves.toMatchObject({ answer: "quoted" });
    expect(received?.rawAudioPath).toBe("/tmp/audio.wav");
    await expect(runSemanticListen(
      { path: "/tmp/audio.wav", question: "Quote", source: "orbital-cloud" as never, provider: "orbital" },
      transcribe,
      async () => ({ answer: "no" }),
    )).rejects.toThrow(SemanticListenError);
  });

  it("returns actionable errors for unavailable LLM and invalid evidence", async () => {
    await expect(runSemanticListen(
      { path: "/tmp/audio.wav", question: "What happened?", source: "voicestudio-local", provider: "voicestudio-llm" },
      transcribe,
      async () => { throw new Error("engine disabled"); },
    )).rejects.toThrow(/selected voicestudio-local LLM is unavailable/);
    await expect(runSemanticListen(
      { path: "/tmp/audio.wav", question: "What happened?", source: "byok", provider: "openai" },
      transcribe,
      async () => ({ answer: "x", evidence: [{ startMs: 3, endMs: 1 }] }),
    )).rejects.toThrow(/invalid evidence range/);
    await expect(runSemanticListen(
      { path: "/tmp/audio.wav", question: "What happened?", source: "byok", provider: "openai" },
      transcribe,
      async () => ({ answer: "x", evidence: [{ start: 1, end: 3 }] }),
    )).rejects.toThrow(/outside the transcript duration/);
  });
});
