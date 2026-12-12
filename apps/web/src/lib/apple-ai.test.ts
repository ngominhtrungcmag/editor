import { beforeEach, describe, expect, it, vi } from "vitest";

const mode = vi.hoisted(() => ({ byok: true }));
vi.mock("./byok-mode", () => ({ byokOnly: () => mode.byok }));
const call = vi.hoisted(() => vi.fn());
vi.mock("./ipc", () => ({ mainBridge: { call } }));

import { MAIN_CHANNELS } from "@desktop/main-channels";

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
