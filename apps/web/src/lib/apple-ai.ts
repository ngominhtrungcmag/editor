import { toast } from "somoto";
import { createEffect, createRoot, createSignal, on } from "solid-js";
import { MAIN_CHANNELS } from "@desktop/main-channels";

import { byokOnly } from "./byok-mode";
import { mainBridge } from "./ipc";
import { invokeTauriMain, isTauriDesktop } from "./tauri-desktop";

import type { Transcript } from "@diffusionstudio/assets";

/** What main reports about Apple's on-device AI on this Mac (see APPLE_AI_STATUS). */
export type AppleStatus = {
  supported: boolean; enabled: boolean; speech: boolean; removeBackground: boolean; transcribe: boolean;
  upscale: boolean; upscaleFactors: number[]; macos: string | null;
  reason?: string;
  reasons?: Partial<Record<"speech" | "removeBackground" | "transcribe" | "upscale", string>>;
  voiceLanguages?: string[];
};

const [status, setStatus] = createSignal<AppleStatus | undefined>();
const [failed, setFailed] = createSignal(false);

/** Asks main again; the status is only ever read in the desktop app. */
export async function refreshAppleAi(): Promise<void> {
  if (!globalThis.window?.desktop) return;
  try {
    setStatus(await mainBridge.call(MAIN_CHANNELS.APPLE_AI_STATUS, undefined));
    setFailed(false);
  } catch {
    setStatus(undefined);
    setFailed(true);
  }
}

// Apple's features exist only in BYOK mode, so the status is read when that mode turns on.
createRoot(() => createEffect(on(byokOnly, (on) => void (on && refreshAppleAi()))));

/** Undefined while loading or when it could not be read. */
export const appleStatus = status;
export const appleStatusFailed = failed;

/** Whether an Apple on-device tool can run now: BYOK mode, Apple enabled, and this Mac's OS has it. */
export const appleCan = (tool: "speech" | "removeBackground" | "transcribe" | "upscale"): boolean => {
  const current = status();
  return byokOnly() && !!current?.supported && current.enabled && current[tool];
};

/** The largest factor this Mac upscales by (the catalog's apple-upscale takes only what it reports). */
export const appleUpscaleFactor = (): number | undefined => {
  const factors = status()?.upscaleFactors ?? [];
  return factors.length ? Math.max(...factors) : undefined;
};

export async function cancelableAppleTool<T>(label: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const notice = toast(label, {
    duration: Infinity,
    dismissible: false,
    cancel: { label: "Cancel", onClick: () => controller.abort() },
  });
  try {
    return await run(controller.signal);
  } finally {
    toast.dismiss(notice);
  }
}

export function encodeAppleMedia(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 24 * 1024) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24 * 1024))));
  }
  return chunks.join("");
}

function decodeMedia(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

type AppleTool =
  | { tool: "speak"; text: string; language: string }
  | { tool: "removeBackground"; bytes: string; mediaType: string }
  | { tool: "upscale"; bytes: string; mediaType: string; scale: number }
  | { tool: "transcribe"; bytes: string; mediaType: string; locale?: string };

async function localApple<T>(tool: AppleTool, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const core = window.__TAURI__?.core;
  if (!core) throw new Error(APPLE_OFF);
  const id = crypto.randomUUID();
  const cancel = () => void invokeTauriMain(core, crypto.randomUUID(), "apple-ai:cancel", { id }).catch(() => {});
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const reply = await invokeTauriMain(core, crypto.randomUUID(), "apple-ai:run", { id, tool });
    signal?.throwIfAborted();
    if (!reply.ok) throw new Error(reply.error);
    return reply.data as T;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

export function appleVoiceAvailable(language: string): boolean {
  const voices = status()?.voiceLanguages;
  const base = language.toLowerCase().split("-")[0];
  return !voices || voices.some((voice) => voice.toLowerCase().split("-")[0] === base);
}

export async function appleSpeak(text: string, language: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  if (!appleCan("speech") || !appleVoiceAvailable(language)) throw new Error("No installed Apple voice matches this language.");
  return decodeMedia((await localApple<{ bytes: string }>({ tool: "speak", text, language }, signal)).bytes);
}

export async function appleUpscale(file: Blob, scale: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  if (file.size > 50 * 1024 * 1024) throw new Error("The image exceeds the Apple AI input limit.");
  const bytes = encodeAppleMedia(new Uint8Array(await file.arrayBuffer()));
  return decodeMedia((await localApple<{ bytes: string }>({ tool: "upscale", bytes, mediaType: file.type, scale }, signal)).bytes);
}

/** The PNG with the background taken out, from an image's bytes. */
export async function appleRemoveBackground(bytes: Uint8Array, mediaType: string, signal?: AbortSignal): Promise<Uint8Array> {
  if (isTauriDesktop()) {
    if (bytes.length > 50 * 1024 * 1024) throw new Error("The image exceeds the Apple AI input limit.");
    return decodeMedia((await localApple<{ bytes: string }>({
      tool: "removeBackground", bytes: encodeAppleMedia(bytes), mediaType,
    }, signal)).bytes);
  }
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
export async function appleTranscribe(file: Blob, locale?: string, signal?: AbortSignal): Promise<Transcript> {
  if (isTauriDesktop()) {
    if (file.size > 128 * 1024 * 1024) throw new Error("The audio exceeds the Apple AI input limit.");
    const bytes = encodeAppleMedia(new Uint8Array(await file.arrayBuffer()));
    const { segments } = await localApple<{ segments: Parameters<typeof toTranscript>[0] }>({
      tool: "transcribe", bytes, mediaType: file.type, locale,
    }, signal);
    return toTranscript(segments);
  }
  const { segments } = await mainBridge.call(MAIN_CHANNELS.APPLE_TRANSCRIBE, {
    bytes: new Uint8Array(await file.arrayBuffer()),
    mediaType: file.type,
    locale,
  });
  return toTranscript(segments);
}

/** The text a tool fails with when Apple is off. */
export const APPLE_OFF = "Apple on-device AI is off or not available on this Mac. Enable it in Settings > AI Providers.";
