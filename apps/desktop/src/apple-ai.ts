/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// On-device Apple AI: runs the native helper (packages/desktop-host/native/apple-ai) for speech,
// cutouts and transcription. Free and keyless, so the only gates are the AI
// source (BYOK), the user's opt-in (the "apple" provider enabled) and what
// this Mac's OS offers. The helper is spawned without a shell; media goes
// through a private temp dir that is always removed.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderError } from "@orbital/ai-providers";
import { trustedSender } from "./credentials/ipc";
import { MAIN_CHANNELS } from "./main-channels";

import type { WebContents } from "electron";
import type { AiSource } from "./main-channels";
import type { mainBridge } from "./main-manager";

export type AppleAiStatus = {
  supported: boolean;
  speech: boolean;
  removeBackground: boolean;
  transcribe: boolean;
  /** VideoToolbox super resolution (macOS 26+). */
  upscale: boolean;
  /** The scale factors this Mac's upscaler offers (4 on the Macs tested; the helper refuses any other). */
  upscaleFactors: number[];
  macos: string | null;
};
export type TranscriptSegment = { start: number; end: number; text: string };

export type Run = (file: string, args: string[], options: { timeout: number; signal?: AbortSignal }) => Promise<{ stdout: string }>;

const run: Run = (file, args, { timeout, signal }) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { timeout, signal, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return resolve({ stdout });
      // The helper reports {"error": "..."} on stderr; a kill or a missing binary has none.
      let message = error.message;
      try {
        message = (JSON.parse(stderr) as { error: string }).error;
      } catch {}
      reject(Object.assign(new Error(message), { killed: "killed" in error && error.killed, aborted: signal?.aborted === true }));
    }),
  );

const OFF: AppleAiStatus = { supported: false, speech: false, removeBackground: false, transcribe: false, upscale: false, upscaleFactors: [], macos: null };
const SPEAK_MS = 2 * 60_000;
const CUTOUT_MS = 60_000;
const UPSCALE_MS = 5 * 60_000; // includes a one-time model download
const TRANSCRIBE_MS = 20 * 60_000; // includes a one-time language-asset download
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 500 * 1024 * 1024;

const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/heic": "heic", "image/tiff": "tiff" };
const AUDIO_EXT: Record<string, string> = {
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/x-m4a": "m4a",
  "audio/aac": "aac", "audio/flac": "flac", "audio/aiff": "aiff", "audio/x-caf": "caf",
};

export type AppleAiDeps = {
  /** Path of the built helper; null when it is not shipped. */
  helper: string | null;
  platform?: NodeJS.Platform;
  run?: Run;
  tmp?: string;
};

export class AppleAi {
  private readonly deps: AppleAiDeps;
  private cached: Promise<AppleAiStatus> | undefined;

  constructor(deps: AppleAiDeps) {
    this.deps = deps;
  }

  /** What this Mac offers, asked of the helper once per launch. */
  status(): Promise<AppleAiStatus> {
    return (this.cached ??= this.probe());
  }

  private async probe(): Promise<AppleAiStatus> {
    const { helper, platform = process.platform } = this.deps;
    if (platform !== "darwin" || !helper || !existsSync(helper)) return OFF;
    try {
      const out = JSON.parse((await (this.deps.run ?? run)(helper, ["status"], { timeout: 15_000 })).stdout) as Record<string, unknown>;
      return {
        supported: true,
        speech: out.speech === true,
        removeBackground: out.removeBackground === true,
        transcribe: out.transcribe === true,
        upscale: out.upscale === true,
        upscaleFactors: Array.isArray(out.upscaleFactors) ? out.upscaleFactors.filter((n): n is number => Number.isInteger(n)) : [],
        macos: typeof out.macos === "string" ? out.macos : null,
      };
    } catch {
      return OFF;
    }
  }

  private async call(capability: "speech" | "removeBackground" | "transcribe" | "upscale", timeout: number, signal: AbortSignal | undefined, job: (dir: string, spawn: (args: string[]) => Promise<void>) => Promise<Uint8Array<ArrayBuffer>>) {
    const status = await this.status();
    if (!status.supported || !status[capability]) throw new ProviderError("unavailable");
    const helper = this.deps.helper!;
    const dir = await mkdtemp(join(this.deps.tmp ?? tmpdir(), "apple-ai-"));
    try {
      return await job(dir, async (args) => {
        try {
          await (this.deps.run ?? run)(helper, args, { timeout, signal });
        } catch (error) {
          const { killed, aborted } = error as { killed?: boolean; aborted?: boolean };
          throw aborted ? new ProviderError("aborted") : killed ? new ProviderError("timeout") : new ProviderError("request-failed");
        }
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** WAV bytes of `text` spoken in `language` (BCP-47). */
  speak = (text: string, language: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> =>
    this.call("speech", SPEAK_MS, signal, async (dir, spawn) => {
      await writeFile(join(dir, "in.txt"), text);
      await spawn(["speak", "--text-file", join(dir, "in.txt"), "--language", language, "--out", join(dir, "out.wav")]);
      return new Uint8Array(await readFile(join(dir, "out.wav")));
    });

  /** PNG with alpha: the image's foreground subject. */
  removeBackground(bytes: Uint8Array, mediaType: string): Promise<Uint8Array<ArrayBuffer>> {
    const ext = IMAGE_EXT[mediaType];
    if (!ext || bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) return Promise.reject(new ProviderError("invalid-input"));
    return this.call("removeBackground", CUTOUT_MS, undefined, async (dir, spawn) => {
      await writeFile(join(dir, `in.${ext}`), bytes);
      await spawn(["remove-background", "--in", join(dir, `in.${ext}`), "--out", join(dir, "out.png")]);
      return new Uint8Array(await readFile(join(dir, "out.png")));
    });
  }

  /** PNG of the image enlarged `scale` times by the on-device super-resolution scaler. */
  upscale = (image: { bytes: Uint8Array; mediaType: string }, scale: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> => {
    const ext = IMAGE_EXT[image.mediaType];
    if (!ext || image.bytes.byteLength === 0 || image.bytes.byteLength > MAX_IMAGE_BYTES || !Number.isInteger(scale))
      return Promise.reject(new ProviderError("invalid-input"));
    return this.call("upscale", UPSCALE_MS, signal, async (dir, spawn) => {
      await writeFile(join(dir, `in.${ext}`), image.bytes);
      await spawn(["upscale", "--in", join(dir, `in.${ext}`), "--scale", String(scale), "--out", join(dir, "out.png")]);
      return new Uint8Array(await readFile(join(dir, "out.png")));
    });
  };

  /** Time-coded text of the audio, in seconds. */
  async transcribe(bytes: Uint8Array, mediaType: string, locale?: string): Promise<{ locale: string; segments: TranscriptSegment[] }> {
    const ext = AUDIO_EXT[mediaType];
    if (!ext || bytes.byteLength === 0 || bytes.byteLength > MAX_AUDIO_BYTES || (locale !== undefined && !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale)))
      throw new ProviderError("invalid-input");
    const out = await this.call("transcribe", TRANSCRIBE_MS, undefined, async (dir, spawn) => {
      await writeFile(join(dir, `in.${ext}`), bytes);
      await spawn(["transcribe", "--in", join(dir, `in.${ext}`), ...(locale ? ["--locale", locale] : []), "--out", join(dir, "out.json")]);
      return new Uint8Array(await readFile(join(dir, "out.json")));
    });
    const parsed = JSON.parse(Buffer.from(out).toString("utf8")) as { locale: string; segments: TranscriptSegment[] };
    return { locale: String(parsed.locale), segments: parsed.segments.map(({ start, end, text }) => ({ start: Number(start), end: Number(end), text: String(text) })) };
  }
}

/** Whether the user turned Apple on (and, for an agent, allowed it), as the vault says. */
export type AppleEnabled = () => Promise<boolean>;

const refused = (message: string) => new Error(message);

/** The renderer's Apple AI calls: BYOK mode only, Apple enabled, capability present, top frame only. */
export function registerAppleAiIpc(
  bridge: Pick<typeof mainBridge, "handle">,
  apple: AppleAi,
  enabled: AppleEnabled,
  aiSource: () => AiSource,
  getContents: (event: Parameters<typeof trustedSender>[0]) => WebContents | undefined,
  appUrl: string,
): void {
  const authorize = (event: Parameters<typeof trustedSender>[0]) => {
    if (!trustedSender(event, getContents(event), appUrl)) throw refused("Untrusted Apple AI request");
  };
  // Every media call is refused here, before any bytes are written to disk.
  const gate = async (capability: "removeBackground" | "transcribe") => {
    if (aiSource() !== "byok") throw refused("Apple AI is a BYOK feature: switch AI source to BYOK in Settings.");
    if (!(await enabled())) throw refused("Apple (on this Mac) is off: turn it on in Settings → AI Providers.");
    const status = await apple.status();
    if (!status.supported || !status[capability]) throw refused("This Mac's macOS version does not offer that Apple AI feature.");
  };
  const media = (request: unknown): { bytes: Uint8Array; mediaType: string; locale?: string } => {
    const { bytes, mediaType, locale } = (request ?? {}) as { bytes?: unknown; mediaType?: unknown; locale?: unknown };
    if (!(bytes instanceof Uint8Array) || typeof mediaType !== "string" || (locale !== undefined && typeof locale !== "string")) throw refused("Invalid Apple AI request");
    return { bytes, mediaType, locale };
  };
  const failure = (error: unknown) => (error instanceof ProviderError ? refused(error.message) : error);

  bridge.handle(MAIN_CHANNELS.APPLE_AI_STATUS, async (request, event) => {
    authorize(event);
    if (request !== undefined) throw refused("Invalid Apple AI request");
    return { ...(await apple.status()), enabled: await enabled() };
  });
  bridge.handle(MAIN_CHANNELS.APPLE_REMOVE_BACKGROUND, async (request, event) => {
    authorize(event);
    const { bytes, mediaType } = media(request);
    await gate("removeBackground");
    return { bytes: await apple.removeBackground(bytes, mediaType).catch((error) => { throw failure(error); }) };
  });
  bridge.handle(MAIN_CHANNELS.APPLE_TRANSCRIBE, async (request, event) => {
    authorize(event);
    const { bytes, mediaType, locale } = media(request);
    await gate("transcribe");
    return await apple.transcribe(bytes, mediaType, locale).catch((error) => { throw failure(error); });
  });
}
