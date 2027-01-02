import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalSpeechService, normalizeWhisperCppTranscript } from "./local-asr";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function service(run: NonNullable<ConstructorParameters<typeof LocalSpeechService>[0]["run"]>) {
  const dir = await mkdtemp(join(tmpdir(), "orbital-local-asr-extended-"));
  dirs.push(dir);
  const helper = join(dir, "whisper-cli");
  const model = join(dir, "ggml-base.bin");
  await writeFile(helper, "binary");
  await writeFile(model, "model");
  return new LocalSpeechService({ helper, model, tmp: dir, run });
}

describe("LocalSpeechService input and cancellation boundaries", () => {
  it.each([
    [{ helper: null, model: "/missing/model.bin" }, "Local ASR helper is not configured."],
    [{ helper: "/missing/whisper-cli", model: "/missing/model.bin" }, "Local ASR helper is missing."],
  ])("reports a deterministic unavailable reason for %j", async (deps, reason) => {
    const local = new LocalSpeechService(deps);
    expect(await local.status()).toMatchObject({ available: false, engine: "whisper.cpp", reason });
  });

  it("reports a missing model after the helper is present", async () => {
    const root = await mkdtemp(join(tmpdir(), "orbital-local-asr-status-"));
    dirs.push(root);
    const helper = join(root, "whisper-cli");
    await writeFile(helper, "binary");
    const local = new LocalSpeechService({ helper, model: join(root, "missing.bin"), tmp: root });
    expect(await local.status()).toMatchObject({ available: false, reason: "No speech model is installed. Install one in Settings > Local speech." });
  });

  it("normalizes legacy segments, drops non-speech tokens, and sorts cues", () => {
    const result = normalizeWhisperCppTranscript({
      language: "vi",
      segments: [
        { start: 2, end: 3, text: "second", tokens: [{ text: "[BLANK]", start: 2, end: 3 }] },
        { start: 1, end: 2, text: "first", tokens: [{ text: "first", start: 1, end: 2 }] },
        null,
        { start: 4, end: 5, text: "<|endoftext|>", tokens: [{ text: "<|endoftext|>", start: 4, end: 5 }] },
      ],
    });
    expect(result.transcript.language).toBe("vi");
    expect(result.transcript.cues.map((cue) => cue.text)).toEqual(["first", "second", "<|endoftext|>"]);
    expect(result.transcript.cues[0]?.words).toHaveLength(1);
    expect(result.wordTiming).toBe("missing");
  });

  it("rejects oversized audio before creating a temporary directory", async () => {
    let spawned = false;
    let tempCreated = false;
    const local = await service(async () => {
      spawned = true;
      return { stdout: "" };
    });
    const before = await readdir(tmpdir());
    await expect(local.transcribe({ bytes: new Uint8Array(200 * 1024 * 1024 + 1), mediaType: "audio/wav" })).rejects.toThrow(/200 MiB/i);
    const after = await readdir(tmpdir());
    tempCreated = after.filter((name) => !before.includes(name) && name.startsWith("orbital-local-asr-")).length > 0;
    expect(spawned).toBe(false);
    expect(tempCreated).toBe(false);
  });

  it("removes the request directory after malformed helper output", async () => {
    const root = await mkdtemp(join(tmpdir(), "orbital-local-asr-malformed-"));
    dirs.push(root);
    const helper = join(root, "whisper-cli");
    const model = join(root, "ggml-base.bin");
    await writeFile(helper, "binary");
    await writeFile(model, "model");
    const local = new LocalSpeechService({ tmp: root, helper, model, run: async (_file, args) => {
      const outputBase = args[args.indexOf("-of") + 1]!;
      await writeFile(`${outputBase}.json`, "not-json");
      return { stdout: "" };
    } });
    await expect(local.transcribe({ bytes: new Uint8Array([1]), mediaType: "audio/wav" })).rejects.toThrow(/Local ASR failed/i);
    expect((await readdir(root)).filter((name) => name.startsWith("orbital-local-asr-"))).toEqual([]);
  });

  it("rejects empty audio before spawning the helper", async () => {
    let spawned = false;
    const local = await service(async () => {
      spawned = true;
      return { stdout: "" };
    });
    await expect(local.transcribe({ bytes: new Uint8Array(), mediaType: "audio/wav" })).rejects.toThrow(/non-empty/i);
    expect(spawned).toBe(false);
  });

  it("cancels an active helper request by request id", async () => {
    let started!: () => void;
    const began = new Promise<void>((resolve) => { started = resolve; });
    const local = await service((_file, _args, options) => new Promise((_resolve, reject) => {
      started();
      const abort = () => reject(Object.assign(new Error("aborted"), { aborted: true }));
      options.signal?.addEventListener("abort", abort, { once: true });
      options.signal?.aborted ? abort() : undefined;
    }));
    const pending = local.transcribe({ bytes: new Uint8Array([1]), mediaType: "audio/wav", requestId: "cancel-me" });
    await began;
    local.cancel("cancel-me");
    await expect(pending).rejects.toThrow(/cancelled/i);
  });

  it("cleans temporary files when the helper fails", async () => {
    const local = await service(async () => { throw new Error("helper failed"); });
    await expect(local.transcribe({ bytes: new Uint8Array([1]), mediaType: "audio/wav" })).rejects.toThrow(/Local ASR failed/);
    const status = await local.status();
    expect(status.available).toBe(true);
  });
});
