import { beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
vi.mock("./ipc", () => ({ mainBridge: { call } }));

import { Conversion } from "mediabunny";
import { localTranscribe } from "./local-asr";

beforeEach(() => {
  call.mockReset();
  vi.restoreAllMocks();
});

function wav(type = "audio/wav"): Blob {
  const pcm = new Uint8Array(4_800 * 2 * 2);
  const header = new DataView(new ArrayBuffer(44));
  header.setUint32(0, 0x52494646); // RIFF
  header.setUint32(4, pcm.length + 36, true);
  header.setUint32(8, 0x57415645); // WAVE
  header.setUint32(12, 0x666d7420); // fmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); // PCM
  header.setUint16(22, 2, true);
  header.setUint32(24, 48_000, true);
  header.setUint32(28, 48_000 * 4, true);
  header.setUint16(32, 4, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461); // data
  header.setUint32(40, pcm.length, true);
  return new Blob([header.buffer, pcm], { type });
}

describe("embedded local ASR bridge", () => {
  it("sends media bytes and maps millisecond cues to the DAPI transcript", async () => {
    const convert = vi.spyOn(Conversion, "init");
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
    const audio = wav();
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
    expect(convert).toHaveBeenCalledWith(expect.objectContaining({
      audio: expect.objectContaining({ sampleRate: 16_000, numberOfChannels: 1, codec: "pcm-s16" }),
    }));
    const sent: Uint8Array = call.mock.calls[0]![1].bytes;
    const header = new DataView(sent.buffer, sent.byteOffset, sent.byteLength);
    expect(header.getUint32(0)).toBe(0x52494646);
    expect(header.getUint16(22, true)).toBe(1);
    expect(header.getUint32(24, true)).toBe(16_000);
    expect(header.getUint16(34, true)).toBe(16);
  });

  it("cancels the native request when the caller aborts", async () => {
    let resolve!: (value: unknown) => void;
    call.mockImplementation((channel: string) => channel === "local-asr:transcribe"
      ? new Promise((done) => { resolve = done; })
      : Promise.resolve());
    const controller = new AbortController();
    const pending = localTranscribe(wav(), { signal: controller.signal });
    await vi.waitFor(() => expect(call).toHaveBeenCalledOnce());
    controller.abort();
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]![0]).toMatch(/local-asr:cancel/);
    resolve({ transcript: { version: 1, cues: [] }, wordTiming: "missing", engine: "whisper.cpp", model: null, device: "cpu" });
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects a malformed response before exposing an empty transcript", async () => {
    call.mockResolvedValueOnce({ transcript: null });
    await expect(localTranscribe(wav())).rejects.toThrow(/invalid transcript/i);
  });

  it("detects input with no media type and still sends WAV", async () => {
    call.mockResolvedValueOnce({
      transcript: { version: 1, cues: [{ id: "cue", startMs: 0, endMs: 10, text: "ok" }] },
      wordTiming: "missing", engine: "whisper.cpp", model: null, device: "cpu",
    });
    await localTranscribe(wav(""));
    expect(call.mock.calls[0]![1]).toMatchObject({ mediaType: "audio/wav" });
  });

  it("reports an unreadable file at conversion time without sending the original audio", async () => {
    await expect(localTranscribe(new Blob(["not audio"], { type: "audio/ogg" }))).rejects.toThrow(/Could not convert audio for local transcription/);
    expect(call).not.toHaveBeenCalled();
  });

  it("cancels an in-progress conversion without making any native request", async () => {
    const started = Promise.withResolvers<void>();
    const converting = Promise.withResolvers<void>();
    const cancel = vi.fn(async () => converting.reject(new Error("conversion canceled")));
    vi.spyOn(Conversion, "init").mockResolvedValue({ isValid: true, cancel, execute: () => {
      started.resolve();
      return converting.promise;
    } } as never);
    const controller = new AbortController();
    const pending = localTranscribe(wav(), { signal: controller.signal });
    await started.promise;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(call).not.toHaveBeenCalled();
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
    await expect(localTranscribe(wav())).resolves.toEqual([{ text: "hello", words: [{ text: "hi", start: 0.01, end: 0.02 }] }]);
  });

  it("does not call the native bridge when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(localTranscribe(new Blob(["audio"], { type: "audio/wav" }), { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(call).not.toHaveBeenCalled();
  });
});

