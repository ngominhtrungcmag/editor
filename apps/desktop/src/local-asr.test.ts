import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalSpeechService, normalizeWhisperCppTranscript } from "./local-asr";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("local ASR", () => {
  it("normalizes whisper.cpp transcription JSON with word timing", () => {
    const result = normalizeWhisperCppTranscript({
      transcription: [{
        timestamps: { from: "00:00:01,000", to: "00:00:02,000" },
        text: "Hello world",
        tokens: [
          { text: "Hello", timestamps: { from: "00:00:01,000", to: "00:00:01,400" }, p: 0.9 },
          { text: "world", timestamps: { from: "00:00:01,500", to: "00:00:02,000" }, p: 0.8 },
        ],
      }],
    }, "en");
    expect(result.wordTiming).toBe("complete");
    expect(result.transcript).toMatchObject({ language: "en", cues: [{ startMs: 1000, endMs: 2000, text: "Hello world" }] });
    expect(result.transcript.cues[0]?.words?.[1]).toMatchObject({ text: "world", startMs: 1500, endMs: 2000 });
  });

  it("treats numeric millisecond offsets as milliseconds", () => {
    const result = normalizeWhisperCppTranscript({
      transcription: [{ offsets: { from: 1_000, to: 2_000 }, text: "hello" }],
    });
    expect(result.transcript.cues[0]).toMatchObject({ startMs: 1_000, endMs: 2_000 });
  });

  it("reports unavailable when helper or model is missing", async () => {
    const service = new LocalSpeechService({ helper: "/missing/whisper-cli", model: "/missing/model.bin" });
    expect(await service.status()).toMatchObject({ available: false, engine: "whisper.cpp", reason: "Local ASR helper is missing." });
  });

  it("runs through an injected helper without a shell and cleans temporary input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbital-asr-test-"));
    dirs.push(dir);
    const helper = join(dir, "whisper-cli");
    const model = join(dir, "model.bin");
    await writeFile(helper, "binary");
    await writeFile(model, "model");
    let received: { file: string; args: string[] } | undefined;
    const service = new LocalSpeechService({
      helper,
      model,
      tmp: dir,
      run: async (file, args) => {
        received = { file, args };
        const outputBase = args[args.indexOf("-of") + 1]!;
        await writeFile(`${outputBase}.json`, JSON.stringify({ segments: [{ start: 0, end: 1, text: "hello" }] }));
        return { stdout: "" };
      },
    });
    const result = await service.transcribe({ bytes: new Uint8Array([1, 2, 3]), mediaType: "audio/wav", language: "en", requestId: "test" });
    expect(received?.file).toBe(helper);
    expect(received?.args).toEqual(expect.arrayContaining(["-m", model, "-l", "en", "--no-prints"]));
    expect(result.transcript.cues[0]?.text).toBe("hello");
  });

  it("maps omitted and regional languages to whisper language arguments", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbital-asr-language-test-"));
    dirs.push(dir);
    const helper = join(dir, "whisper-cli");
    const model = join(dir, "model.bin");
    await writeFile(helper, "binary");
    await writeFile(model, "model");
    const calls: string[][] = [];
    const local = new LocalSpeechService({ helper, model, tmp: dir, run: async (_file, args) => {
      calls.push(args);
      const outputBase = args[args.indexOf("-of") + 1]!;
      await writeFile(`${outputBase}.json`, JSON.stringify({ segments: [{ start: 0, end: 1, text: "hello" }] }));
      return { stdout: "" };
    } });
    await local.transcribe({ bytes: new Uint8Array([1]), mediaType: "audio/wav" });
    await local.transcribe({ bytes: new Uint8Array([1]), mediaType: "audio/wav", language: "en-US" });
    expect(calls.map((args) => args[args.indexOf("-l") + 1])).toEqual(["auto", "en"]);
  });

  it("uses helper output when it exits successfully without JSON", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbital-asr-output-test-"));
    dirs.push(dir);
    const helper = join(dir, "whisper-cli");
    const model = join(dir, "model.bin");
    await writeFile(helper, "binary");
    await writeFile(model, "model");
    const local = new LocalSpeechService({ helper, model, tmp: dir, run: async () => ({ stdout: "usage: whisper-cli -m MODEL" }) });
    await expect(local.transcribe({ bytes: new Uint8Array([1]), mediaType: "audio/wav" })).rejects.toThrow("usage: whisper-cli -m MODEL");
  });

  it("rejects a request when the model changed after the renderer's cache lookup", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbital-asr-model-test-"));
    dirs.push(dir);
    const model = join(dir, "ggml-base.bin");
    await writeFile(model, "model");
    const local = new LocalSpeechService({ helper: model, model, tmp: dir });
    await expect(local.transcribe({ bytes: new Uint8Array([1]), mediaType: "audio/wav", expectedModel: "ggml-tiny.bin" }))
      .rejects.toThrow("The selected Whisper model changed");
  });

  it("rejects unsupported media types before writing input", async () => {
    const service = new LocalSpeechService({ helper: "/helper", model: "/model" });
    await expect(service.transcribe({ bytes: new Uint8Array([1]), mediaType: "application/json" })).rejects.toThrow(/does not support media type/);
  });
});

