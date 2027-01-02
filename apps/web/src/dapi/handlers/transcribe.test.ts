import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mode = vi.hoisted(() => ({ byok: false, apple: false, local: false, model: "/ggml-tiny.bin" }));
vi.mock("@/lib/byok-mode", () => ({ byokOnly: () => mode.byok, readLocalSpeech: async () => mode.local, CLOUD_OFF: "cloud is off" }));
vi.mock("@/lib/ipc", () => ({ mainBridge: { call: async () => ({ available: true, model: mode.model }) } }));
const appleTranscribe = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apple-ai", () => ({ appleCan: () => mode.apple, appleTranscribe, APPLE_OFF: "Enable Apple in Settings > AI Providers." }));
const localTranscribe = vi.hoisted(() => vi.fn());
vi.mock("@/lib/local-asr", () => ({ localTranscribe }));
const runJob = vi.hoisted(() => vi.fn());
vi.mock("@/lib/jobs", () => ({ runJob, jobFailure: vi.fn() }));
const sha256 = vi.hoisted(() => vi.fn<(audio: Blob) => Promise<string>>());
const uploadFile = vi.hoisted(() => vi.fn());
vi.mock("@/lib/uploads", () => ({ uploadFile, sha256 }));
const resolveAsset = vi.hoisted(() => vi.fn());
vi.mock("../lib/assets", () => ({ resolveAsset, requireAssetType: vi.fn() }));
const audioFile = vi.hoisted(() => vi.fn<() => Promise<Blob>>());
vi.mock("../lib/audio", () => ({ audioFile }));
const requireSignIn = vi.hoisted(() => vi.fn());
vi.mock("../lib/remote", () => ({ requireSignIn, apiError: (e: unknown) => e }));

let transcribe: typeof import("./transcribe").transcribe;
const ctx = { signal: new AbortController().signal } as never;
const run = () => transcribe({ path: "a.mp3" } as never, ctx);
const segments = [{ text: "hi", words: [{ text: "hi", start: 0, end: 1 }] }];

beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  ({ transcribe } = await import("./transcribe"));
  mode.byok = false;
  mode.apple = false;
  mode.local = false;
  mode.model = "/ggml-tiny.bin";
  sha256.mockImplementation((audio: Blob) => audio.text());
  audioFile.mockResolvedValue(new Blob(["a"]));
  vi.stubGlobal("navigator", { language: "en-US" });
});

afterEach(() => vi.unstubAllGlobals());

describe("transcribe routing by AI source", () => {
  it("BYOK with Apple off is refused, naming Settings > AI Providers, before the asset is read", async () => {
    mode.byok = true;
    await expect(run()).rejects.toMatchObject({ code: "unsupported", message: expect.stringContaining("Settings > AI Providers") });
    expect(resolveAsset).not.toHaveBeenCalled();
  });

  it("BYOK with Apple on transcribes on this Mac: no sign-in, no Cloud job", async () => {
    mode.byok = mode.apple = true;
    appleTranscribe.mockResolvedValue(segments);
    expect(await run()).toEqual({ segments });
    expect(requireSignIn).not.toHaveBeenCalled();
    expect(runJob).not.toHaveBeenCalled();
  });

  it("reuses a successful Apple transcript for the same audio and coalesces concurrent calls", async () => {
    mode.byok = mode.apple = true;
    appleTranscribe.mockResolvedValue(segments);
    const first = run();
    const second = run();
    await expect(Promise.all([first, second])).resolves.toEqual([{ segments }, { segments }]);
    await expect(run()).resolves.toEqual({ segments });
    expect(appleTranscribe).toHaveBeenCalledTimes(1);
  });

  it("invalidates Apple transcripts when the browser locale changes and leaves language selection to Apple", async () => {
    mode.byok = mode.apple = true;
    appleTranscribe.mockResolvedValue(segments);
    await run();
    vi.stubGlobal("navigator", { language: "fr-CA" });
    await run();
    await run();
    expect(appleTranscribe).toHaveBeenCalledTimes(2);
    expect(appleTranscribe).toHaveBeenNthCalledWith(1, expect.any(Blob));
    expect(appleTranscribe).toHaveBeenNthCalledWith(2, expect.any(Blob));
  });

  it("checks the Apple gate before reusing a transcript", async () => {
    mode.byok = mode.apple = true;
    appleTranscribe.mockResolvedValue(segments);
    await run();
    mode.apple = false;
    await expect(run()).rejects.toMatchObject({ code: "unsupported" });
    expect(appleTranscribe).toHaveBeenCalledTimes(1);
    expect(resolveAsset).toHaveBeenCalledTimes(1);
  });

  it("does not reuse an Apple transcript for the same bytes with another media type", async () => {
    mode.byok = mode.apple = true;
    appleTranscribe.mockResolvedValueOnce(segments).mockRejectedValueOnce(new Error("invalid-input"));
    audioFile.mockResolvedValueOnce(new Blob(["a"], { type: "audio/mpeg" }));
    await run();
    audioFile.mockResolvedValueOnce(new Blob(["a"], { type: "audio/ogg" }));
    await expect(run()).rejects.toThrow("invalid-input");
    expect(appleTranscribe).toHaveBeenCalledTimes(2);
  });

  it("evicts the oldest completed Apple transcript when the session cache fills", async () => {
    mode.byok = mode.apple = true;
    appleTranscribe.mockResolvedValue(segments);
    await run();
    for (let i = 0; i < 16; i += 1) {
      sha256.mockResolvedValueOnce(`audio-${i}`);
      await run();
    }
    sha256.mockResolvedValueOnce("audio-15");
    await run();
    expect(appleTranscribe).toHaveBeenCalledTimes(17);
    await run();
    expect(appleTranscribe).toHaveBeenCalledTimes(18);
  });

  it("transcribes changed audio and retries after an Apple failure", async () => {
    mode.byok = mode.apple = true;
    appleTranscribe.mockRejectedValueOnce(new Error("temporary")).mockResolvedValue(segments);
    await expect(run()).rejects.toThrow("temporary");
    await expect(run()).resolves.toEqual({ segments });
    expect(appleTranscribe).toHaveBeenCalledTimes(2);

    audioFile.mockResolvedValueOnce(new Blob(["changed audio"]));
    await expect(run()).resolves.toEqual({ segments });
    expect(appleTranscribe).toHaveBeenCalledTimes(3);
  });

  it("keeps Apple and cloud transcript caches isolated", async () => {
    mode.byok = mode.apple = true;
    appleTranscribe.mockResolvedValue(segments);
    await run();

    mode.byok = false;
    runJob.mockRejectedValue(new Error("cloud failure"));
    await expect(run()).rejects.toThrow("cloud failure");
    expect(appleTranscribe).toHaveBeenCalledTimes(1);
    expect(runJob).toHaveBeenCalledTimes(1);
  });

  it("Cloud mode never reaches Apple", async () => {
    mode.apple = true;
    runJob.mockResolvedValue({ status: "failed" });
    await run().catch(() => {});
    expect(requireSignIn).toHaveBeenCalled();
    expect(appleTranscribe).not.toHaveBeenCalled();
  });

  it("rejects repeated silent clips without caching an empty success", async () => {
    mode.local = true;
    localTranscribe.mockResolvedValue([]);
    await expect(run()).rejects.toThrow("No speech detected");
    await expect(run()).rejects.toThrow("No speech detected");
    expect(localTranscribe).toHaveBeenCalledTimes(2);
  });

  it("local source uses the embedded ASR bridge without sign-in or Cloud", async () => {
    mode.local = true;
    localTranscribe.mockResolvedValue(segments);
    await expect(run()).resolves.toEqual({ segments });
    expect(localTranscribe).toHaveBeenCalledWith(expect.any(Blob), { signal: expect.any(AbortSignal), expectedModel: mode.model });
    expect(requireSignIn).not.toHaveBeenCalled();
    expect(runJob).not.toHaveBeenCalled();
  });

  it.each([false, true])("prefers Whisper in BYOK mode when Apple availability is %s", async (apple) => {
    mode.byok = mode.local = true;
    mode.apple = apple;
    localTranscribe.mockResolvedValue(segments);
    await expect(run()).resolves.toEqual({ segments });
    expect(appleTranscribe).not.toHaveBeenCalled();
    expect(requireSignIn).not.toHaveBeenCalled();
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("isolates completed transcripts by model and ignores the browser locale", async () => {
    mode.local = true;
    const base = [{ text: "Base result", words: [] }];
    localTranscribe.mockResolvedValueOnce(segments).mockResolvedValueOnce(base);
    await expect(run()).resolves.toEqual({ segments });
    vi.stubGlobal("navigator", { language: "fr-CA" });
    await expect(run()).resolves.toEqual({ segments });
    mode.model = "/ggml-base.bin";
    await expect(run()).resolves.toEqual({ segments: base });
    expect(localTranscribe).toHaveBeenCalledTimes(2);
  });

  it("does not join the previous model's pending transcript after a switch", async () => {
    mode.local = true;
    const tiny = Promise.withResolvers<typeof segments>();
    const base = [{ text: "Base result", words: [] }];
    localTranscribe.mockReturnValueOnce(tiny.promise).mockResolvedValueOnce(base);
    const inFlight = run();
    await vi.waitFor(() => expect(localTranscribe).toHaveBeenCalledOnce());
    mode.model = "/ggml-base.bin";
    await expect(run()).resolves.toEqual({ segments: base });
    tiny.resolve(segments);
    await expect(inFlight).resolves.toEqual({ segments });
  });

  it("does not fall back to the Cloud on a Whisper error", async () => {
    mode.local = true;
    localTranscribe.mockRejectedValue(new Error("Whisper failed"));
    await expect(run()).rejects.toThrow("Whisper failed");
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("does not upload when Local speech is enabled during audio extraction", async () => {
    audioFile.mockImplementation(async () => {
      mode.local = true;
      return new Blob(["a"]);
    });
    await expect(run()).rejects.toThrow("Local speech was enabled");
    expect(uploadFile).not.toHaveBeenCalled();
  });
});
