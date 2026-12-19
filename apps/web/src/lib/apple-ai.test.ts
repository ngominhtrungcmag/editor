import { beforeEach, describe, expect, it, vi } from "vitest";

const mode = vi.hoisted(() => ({ byok: true }));
vi.mock("./byok-mode", () => ({ byokOnly: () => mode.byok }));
const call = vi.hoisted(() => vi.fn());
vi.mock("./ipc", () => ({ mainBridge: { call } }));
const native = vi.hoisted(() => ({ active: false, invoke: vi.fn() }));
vi.mock("./tauri-desktop", () => ({
  isTauriDesktop: () => native.active,
  invokeTauriMain: native.invoke,
}));

import { MAIN_CHANNELS } from "@desktop-host/main-channels";

async function load(status: object | Error) {
  vi.resetModules();
  vi.stubGlobal("window", { desktop: {} });
  if (status instanceof Error) call.mockRejectedValue(status);
  else call.mockResolvedValue(status);
  const apple = await import("./apple-ai");
  await apple.refreshAppleAi();
  return apple;
}

const on = { supported: true, enabled: true, speech: true, removeBackground: true, transcribe: false, macos: "26.0" };

beforeEach(() => {
  call.mockReset();
  mode.byok = true;
  native.active = false;
  native.invoke.mockReset();
});

describe("appleCan", () => {
  it("needs BYOK mode, Apple enabled, and the capability on this Mac", async () => {
    const apple = await load(on);
    expect(apple.appleCan("removeBackground")).toBe(true);
    expect(apple.appleCan("transcribe")).toBe(false);
    mode.byok = false;
    expect(apple.appleCan("removeBackground")).toBe(false);
  });

  it.each([{ ...on, enabled: false }, { ...on, supported: false }])("is off when %o", async (status) => {
    expect((await load(status)).appleCan("removeBackground")).toBe(false);
  });

  it("is off, and flagged, when the status can't be read", async () => {
    const apple = await load(new Error("no"));
    expect(apple.appleCan("removeBackground")).toBe(false);
    expect(apple.appleStatusFailed()).toBe(true);
  });
});

describe("toTranscript", () => {
  it("splits a phrase into words timed by length and drops empty segments", async () => {
    const { toTranscript } = await load(on);
    const [segment, ...rest] = toTranscript([
      { start: 1, end: 3, text: " ab  cdef " },
      { start: 3, end: 4, text: "  " },
    ]);
    expect(rest).toEqual([]);
    expect(segment!.text).toBe("ab cdef");
    expect(segment!.words).toEqual([
      { text: "ab", start: 1, end: 1 + 2 / 3 },
      { text: "cdef", start: 1 + 2 / 3, end: 3 },
    ]);
  });
});

describe("appleTranscribe", () => {
  it("sends the audio's bytes with its type and maps the answer", async () => {
    const { appleTranscribe } = await load(on);
    call.mockResolvedValue({ locale: "en-US", segments: [{ start: 0, end: 1, text: "hi" }] });
    const transcript = await appleTranscribe(new Blob([new Uint8Array([1, 2])], { type: "audio/ogg" }), "en-US");
    expect(call).toHaveBeenLastCalledWith(MAIN_CHANNELS.APPLE_TRANSCRIBE, { bytes: new Uint8Array([1, 2]), mediaType: "audio/ogg", locale: "en-US" });
    expect(transcript).toEqual([{ text: "hi", words: [{ text: "hi", start: 0, end: 1 }] }]);
  });
});


describe("Tauri Apple media", () => {
  it("converts a native cutout result and sends bounded binary input as base64", async () => {
    const { appleRemoveBackground } = await load(on);
    native.active = true;
    Object.assign(window, { __TAURI__: { core: {} } });
    native.invoke.mockResolvedValue({ ok: true, data: { bytes: "AwQ=" } });
    expect(await appleRemoveBackground(new Uint8Array([1, 2]), "image/png")).toEqual(new Uint8Array([3, 4]));
    expect(native.invoke).toHaveBeenCalledWith({}, expect.any(String), "apple-ai:run", {
      id: expect.any(String), tool: { tool: "removeBackground", bytes: "AQI=", mediaType: "image/png" },
    });
  });

  it("cancels the same native request and ignores a late result", async () => {
    const { appleSpeak, appleVoiceAvailable } = await load({ ...on, voiceLanguages: ["en-US"] });
    native.active = true;
    Object.assign(window, { __TAURI__: { core: {} } });
    expect(appleVoiceAvailable("en-GB")).toBe(true);
    expect(appleVoiceAvailable("fr-FR")).toBe(false);
    const running = Promise.withResolvers<unknown>();
    native.invoke.mockImplementation((_core, _id, channel) => channel === "apple-ai:run" ? running.promise : Promise.resolve({ ok: true }));
    const controller = new AbortController();
    const result = appleSpeak("Test", "en-US", controller.signal);
    const task = native.invoke.mock.calls[0]?.[3];
    controller.abort();
    expect(native.invoke).toHaveBeenLastCalledWith({}, expect.any(String), "apple-ai:cancel", { id: task.id });
    running.resolve({ ok: true, data: { bytes: "AwQ=" } });
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });
});
