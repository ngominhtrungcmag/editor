import { beforeEach, describe, expect, it, vi } from "vitest";

const current = vi.hoisted(() => ({ source: "voicestudio-local" as string, local: true, legacy: false }));
vi.mock("@/lib/byok-mode", () => ({ currentAiSource: () => current.source, readLocalSpeech: async () => current.local }));
vi.mock("@/lib/desktop", () => ({ isLegacyDesktop: () => current.legacy }));
vi.mock("../lib/assets", () => ({
  resolveAsset: vi.fn(async () => ({ type: "AUDIO", id: "a" })),
  requireAssetType: vi.fn(),
}));
vi.mock("../lib/audio", () => ({ audioFile: vi.fn(async () => new Blob(["audio"], { type: "audio/wav" })) }));
const localTranscribeDetailed = vi.hoisted(() => vi.fn());
vi.mock("@/lib/local-asr", () => ({ localTranscribeDetailed }));

import { semanticListen, setSemanticListenLlm } from "./semantic-listen";

const ctx = { signal: new AbortController().signal } as never;

beforeEach(() => {
  vi.clearAllMocks();
  current.source = "voicestudio-local";
  current.local = true;
  current.legacy = false;
  localTranscribeDetailed.mockResolvedValue({
    transcript: {
      version: 1,
      language: "vi",
      cues: [{ id: "1", startMs: 0, endMs: 1000, text: "Xin chao", words: [{ text: "Xin", startMs: 0, endMs: 400 }] }],
    },
    wordTiming: "complete",
    engine: "whisper.cpp",
    model: "ggml-base.bin",
    device: "metal",
  });
  setSemanticListenLlm(async () => ({ answer: "Greeting", evidence: [{ startMs: 0, endMs: 1000, quote: "Xin chao" }] }));
});

describe("semantic_listen DAPI handler", () => {
  it("transcribes with embedded ASR before asking the selected LLM", async () => {
    const result = await semanticListen({ path: "audio.wav", question: "What is said?", source: "voicestudio-local", provider: "local-llm", rawAudio: false }, ctx);
    expect(result.answer).toBe("Greeting");
    expect(result.evidenceStatus).toBe("present");
    expect(localTranscribeDetailed).toHaveBeenCalled();
  });

  it("refuses a source that is not selected at the app boundary", async () => {
    current.source = "cloud";
    current.local = false;
    await expect(semanticListen({ path: "audio.wav", question: "What?", source: "voicestudio-local", provider: "local-llm", rawAudio: false }, ctx)).rejects.toThrow(/Enable Local speech/);
  });

  it("refuses legacy hosts before resolving an asset", async () => {
    current.legacy = true;
    await expect(semanticListen({ path: "audio.wav", question: "What?", source: "voicestudio-local", provider: "local-llm", rawAudio: false }, ctx)).rejects.toMatchObject({ code: "unsupported" });
    const { resolveAsset } = await import("../lib/assets");
    expect(resolveAsset).not.toHaveBeenCalled();
  });

  it("passes raw-audio opt-in and the selected provider to the LLM", async () => {
    const ask = vi.fn(async (input: { provider: string; source: string; rawAudioPath?: string }) => {
      expect(input.provider).toBe("local-llm");
      expect(input.source).toBe("voicestudio-local");
      expect(input.rawAudioPath).toBe("audio.wav");
      return { answer: "Greeting" };
    });
    setSemanticListenLlm(ask);
    await expect(semanticListen({ path: "audio.wav", question: "What?", source: "voicestudio-local", provider: "local-llm", rawAudio: true }, ctx)).resolves.toMatchObject({ answer: "Greeting", evidenceStatus: "none" });
    expect(ask).toHaveBeenCalledOnce();
  });

  it("rejects evidence outside the transcript duration", async () => {
    setSemanticListenLlm(async () => ({ answer: "Greeting", evidence: [{ startMs: 0, endMs: 1001 }] }));
    await expect(semanticListen({ path: "audio.wav", question: "What?", source: "voicestudio-local", provider: "local-llm", rawAudio: false }, ctx)).rejects.toThrow(/outside the transcript duration/i);
  });

  it("rejects malformed evidence ranges", async () => {
    setSemanticListenLlm(async () => ({ answer: "Greeting", evidence: [{ startMs: 900, endMs: 100 }] }));
    await expect(semanticListen({ path: "audio.wav", question: "What?", source: "voicestudio-local", provider: "local-llm", rawAudio: false }, ctx)).rejects.toThrow(/invalid evidence range/i);
  });

  it("surfaces an unavailable selected LLM with an actionable error", async () => {
    setSemanticListenLlm(async () => { throw new Error("connection refused"); });
    await expect(semanticListen({ path: "audio.wav", question: "What?", source: "voicestudio-local", provider: "local-llm", rawAudio: false }, ctx)).rejects.toThrow(/selected voicestudio-local LLM is unavailable/i);
  });

  it("rejects an empty transcript before calling the LLM", async () => {
    localTranscribeDetailed.mockResolvedValueOnce({
      transcript: { version: 1, cues: [] }, wordTiming: "missing", engine: "whisper.cpp", model: null, device: "cpu",
    });
    const ask = vi.fn(async () => ({ answer: "unused" }));
    setSemanticListenLlm(ask);
    await expect(semanticListen({ path: "audio.wav", question: "What?", source: "voicestudio-local", provider: "local-llm", rawAudio: false }, ctx)).rejects.toThrow(/no speech/i);
    expect(ask).not.toHaveBeenCalled();
  });
});

