import { createEffect, createRoot, createSignal, on } from "solid-js";
import { MAIN_CHANNELS } from "@desktop/main-channels";

import { byokOnly } from "./byok-mode";
import { mainBridge } from "./ipc";

import type { Transcript } from "@diffusionstudio/assets";

/** What main reports about Apple's on-device AI on this Mac (see APPLE_AI_STATUS). */
export type AppleStatus = { supported: boolean; enabled: boolean; speech: boolean; removeBackground: boolean; transcribe: boolean; upscale: boolean; upscaleFactors: number[]; macos: string | null };

const [status, setStatus] = createSignal<AppleStatus | undefined>();
const [failed, setFailed] = createSignal(false);

/** Asks main again; the status is only ever read in the desktop app. */
export async function refreshAppleAi(): Promise<void> {
  if (!globalThis.window?.desktop) return;
  try {
    setStatus(await mainBridge.call(MAIN_CHANNELS.APPLE_AI_STATUS, undefined));
    setFailed(false);
  } catch {
    setFailed(true);
  }
}

// Apple's features exist only in BYOK mode, so the status is read when that mode turns on.
createRoot(() => createEffect(on(byokOnly, (on) => void (on && refreshAppleAi()))));

/** Undefined while loading or when it could not be read. */
export const appleStatus = status;
export const appleStatusFailed = failed;

/** Whether an Apple on-device tool can run now: BYOK mode, Apple enabled, and this Mac's OS has it. */
export const appleCan = (tool: "removeBackground" | "transcribe" | "upscale"): boolean => {
  const current = status();
  return byokOnly() && !!current?.supported && current.enabled && current[tool];
};

/** The largest factor this Mac upscales by (the catalog's apple-upscale takes only what it reports). */
export const appleUpscaleFactor = (): number | undefined => {
  const factors = status()?.upscaleFactors ?? [];
  return factors.length ? Math.max(...factors) : undefined;
};

/** The PNG with the background taken out, from an image's bytes; main refuses unless Apple is on. */
export async function appleRemoveBackground(bytes: Uint8Array, mediaType: string): Promise<Uint8Array> {
  return (await mainBridge.call(MAIN_CHANNELS.APPLE_REMOVE_BACKGROUND, { bytes, mediaType })).bytes;
}

/** Apple's segments (seconds) as the transcript the captions read; it times phrases, so each word gets a share of its phrase by length. */
export function toTranscript(segments: { start: number; end: number; text: string }[]): Transcript {
  return segments
    .filter((segment) => segment.text.trim())
    .map(({ start, end, text }) => {
      const list = text.trim().split(/\s+/);
      const total = list.reduce((sum, word) => sum + word.length, 0);
      let at = start;
      const words = list.map((word) => {
        const from = at;
        at += ((end - start) * word.length) / total;
        return { text: word, start: from, end: at };
      });
      return { text: list.join(" "), words };
    });
}

/** The transcript of audio, on this Mac; main refuses unless Apple is on. */
export async function appleTranscribe(file: Blob, locale?: string): Promise<Transcript> {
  const { segments } = await mainBridge.call(MAIN_CHANNELS.APPLE_TRANSCRIBE, {
    bytes: new Uint8Array(await file.arrayBuffer()),
    mediaType: file.type,
    locale,
  });
  return toTranscript(segments);
}

/** The text a tool fails with when Apple is off. */
export const APPLE_OFF = "Apple on-device AI is off or not available on this Mac. Enable it in Settings > AI Providers.";
