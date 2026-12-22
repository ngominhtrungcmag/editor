import { beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
vi.mock("./ipc", () => ({ mainBridge: { call } }));

import { localTranscribe } from "./local-asr";

beforeEach(() => call.mockReset());

describe("embedded local ASR bridge", () => {
  it("sends media bytes and maps millisecond cues to the DAPI transcript", async () => {
    call.mockResolvedValueOnce({
      transcript: {
        version: 1,
        language: "vi",
        cues: [{
          id: "cue-1",
          startMs: 100,
          endMs: 900,
          text: "Xin chào",
          words: [{ text: "Xin", startMs: 100, endMs: 400, confidence: 0.9 }],
        }],
      },
      wordTiming: "complete",
      engine: "whisper.cpp",
      model: "ggml-base.bin",
      device: "metal",
    });
    const audio = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" });
    await expect(localTranscribe(audio, { language: "vi", diarize: true })).resolves.toEqual([{
      text: "Xin chào",
      words: [{ text: "Xin", start: 0.1, end: 0.4 }],
    }]);
    expect(call).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      mediaType: "audio/wav",
      language: "vi",
      diarize: true,
      requestId: expect.any(String),
      bytes: expect.any(Uint8Array),
    }));
  });

  it("cancels the native request when the caller aborts", async () => {
    let resolve!: (value: unknown) => void;
    call.mockImplementation((channel: string) => channel === "local-asr:transcribe"
      ? new Promise((done) => { resolve = done; })
      : Promise.resolve());
    const controller = new AbortController();
    const pending = localTranscribe(new Blob(["audio"], { type: "audio/ogg" }), { signal: controller.signal });
    await new Promise((done) => setTimeout(done, 0));
    controller.abort();
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]![0]).toMatch(/local-asr:cancel/);
    resolve({ transcript: { version: 1, cues: [] }, wordTiming: "missing", engine: "whisper.cpp", model: null, device: "cpu" });
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects a malformed response before exposing an empty transcript", async () => {
    call.mockResolvedValueOnce({ transcript: null });
    await expect(localTranscribe(new Blob(["audio"], { type: "audio/wav" }))).rejects.toThrow(/invalid transcript/i);
  });

  it("uses audio/ogg when the blob has no media type", async () => {
    call.mockResolvedValueOnce({
      transcript: { version: 1, cues: [{ id: "cue", startMs: 0, endMs: 10, text: "ok" }] },
      wordTiming: "missing", engine: "whisper.cpp", model: null, device: "cpu",
    });
    await localTranscribe(new Blob(["audio"]));
    expect(call.mock.calls[0]![1]).toMatchObject({ mediaType: "audio/ogg" });
  });

  it("filters blank cues and words while trimming transcript text", async () => {
    call.mockResolvedValueOnce({
      transcript: {
        version: 1,
        cues: [
          { id: "blank", startMs: 0, endMs: 10, text: "   ", words: [{ text: "  ", startMs: 0, endMs: 10 }] },
          { id: "speech", startMs: 10, endMs: 20, text: "  hello  ", words: [{ text: " hi ", startMs: 10, endMs: 20 }] },
        ],
      },
      wordTiming: "complete", engine: "whisper.cpp", model: null, device: "cpu",
    });
    await expect(localTranscribe(new Blob(["audio"], { type: "audio/wav" }))).resolves.toEqual([{ text: "hello", words: [{ text: "hi", start: 0.01, end: 0.02 }] }]);
  });

  it("does not call the native bridge when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(localTranscribe(new Blob(["audio"], { type: "audio/wav" }), { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(call).not.toHaveBeenCalled();
  });
});

