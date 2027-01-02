/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { trustedSender } from "./credentials/ipc";
import { LOCAL_ASR_MAX_AUDIO_BYTES, MAIN_CHANNELS } from "./main-channels";

import type { WebContents } from "electron";
import type {
  LocalAsrCue,
  LocalAsrDevice,
  LocalAsrStatus,
  LocalAsrTranscribeRequest,
  LocalAsrTranscribeResponse,
  LocalAsrWord,
} from "./main-channels";
import type { mainBridge } from "./main-manager";

const TRANSCRIBE_TIMEOUT_MS = 20 * 60_000;
const AUDIO_EXTENSIONS: Record<string, string> = {
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mpeg": "mp3",
};

export type LocalAsrRun = (
  file: string,
  args: string[],
  options: { timeout: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv },
) => Promise<{ stdout: string; stderr?: string }>;

const run: LocalAsrRun = (file, args, { timeout, signal, env }) =>
  new Promise((resolve, reject) => {
    execFile(file, args, {
      timeout,
      signal,
      env,
      killSignal: "SIGKILL",
      maxBuffer: 8 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (!error) return resolve({ stdout, stderr });
      const message = stderr.trim() || error.message || "Local ASR failed";
      reject(Object.assign(new Error(message), {
        aborted: signal?.aborted === true,
        killed: "killed" in error && error.killed,
      }));
    });
  });

/** tinyasr models run in their own engine; every other model file belongs to whisper.cpp. */
export function isTinyAsrModel(path: string): boolean {
  return path.endsWith(".tzf.gz");
}

export type LocalAsrDeps = {
  helper: string | null;
  /** Bundled Node script for tinyasr models, run by Electron itself in Node mode. */
  tinyAsrHelper?: string;
  model: string | null | (() => Promise<string | null>);
  device?: LocalAsrDevice;
  tmp?: string;
  run?: LocalAsrRun;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseTime(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value > 10_000 ? value / 1000 : value;
  if (typeof value !== "string") return undefined;
  const text = value.trim().replace(",", ".");
  const parts = text.split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return undefined;
  if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
  const seconds = Number(text);
  return Number.isFinite(seconds) ? seconds : undefined;
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isSpeechToken(value: string): boolean {
  return value.length > 0 && !/^\[.*\]$/.test(value) && !/^<.*>$/.test(value);
}

function timeFrom(data: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const raw = data[key];
    const value = key.toLowerCase().endsWith("ms") && typeof raw === "number" && Number.isFinite(raw)
      ? raw / 1000
      : parseTime(raw);
    if (value !== undefined) return value;
  }
  return undefined;
}

function timeFromMilliseconds(data: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = data[key];
    if (typeof value === "number" && Number.isFinite(value)) return value / 1000;
  }
  return undefined;
}

function word(value: unknown, fallbackStart: number, fallbackEnd: number): LocalAsrWord | null {
  const data = object(value);
  if (!data) return null;
  const content = text(data.text ?? data.word ?? data.token);
  if (!isSpeechToken(content)) return null;
  const timestamps = object(data.timestamps) ?? object(data.timestamp);
  const start = timeFrom(data, ["start", "start_time", "startMs"]) ?? (timestamps ? timeFrom(timestamps, ["from", "start", "start_time"]) : undefined);
  const end = timeFrom(data, ["end", "end_time", "endMs"]) ?? (timestamps ? timeFrom(timestamps, ["to", "end", "end_time"]) : undefined);
  const confidence = data.probability ?? data.confidence ?? data.p;
  return {
    text: content,
    startMs: Math.round((start ?? fallbackStart) * 1000),
    endMs: Math.round((end ?? fallbackEnd) * 1000),
    ...(typeof confidence === "number" && Number.isFinite(confidence) ? { confidence } : {}),
  };
}

function cue(value: unknown, index: number): { cue: LocalAsrCue; completeWords: boolean } | null {
  const data = object(value);
  if (!data) return null;
  const timestamps = object(data.timestamps) ?? object(data.timestamp);
  const offsets = object(data.offsets);
  const start = timeFrom(data, ["start", "start_time", "startMs"])
    ?? (timestamps ? timeFrom(timestamps, ["from", "start", "start_time"]) : undefined)
    ?? (offsets ? timeFromMilliseconds(offsets, ["from", "start"]) : undefined)
    ?? 0;
  const end = timeFrom(data, ["end", "end_time", "endMs"])
    ?? (timestamps ? timeFrom(timestamps, ["to", "end", "end_time"]) : undefined)
    ?? (offsets ? timeFromMilliseconds(offsets, ["to", "end"]) : undefined)
    ?? start;
  const content = text(data.text ?? data.transcript ?? data.content);
  const rawWords = Array.isArray(data.words) ? data.words : Array.isArray(data.tokens) ? data.tokens : undefined;
  const words = rawWords?.map((item) => word(item, start, end)).filter((item): item is LocalAsrWord => item !== null);
  const meaningfulWords = rawWords?.filter((item) => {
    const data = object(item);
    return data ? isSpeechToken(text(data.text ?? data.word ?? data.token)) : false;
  }).length ?? 0;
  const speaker = text(data.speaker ?? data.speakerId);
  return {
    cue: {
      id: text(data.id) || `local-asr-${index + 1}`,
      startMs: Math.max(0, Math.round(start * 1000)),
      endMs: Math.max(0, Math.round(end * 1000)),
      text: content,
      ...(speaker ? { speaker } : {}),
      ...(words && words.length ? { words } : {}),
    },
    completeWords: Boolean(meaningfulWords > 0 && words?.length === meaningfulWords),
  };
}

/** Parse the JSON shapes emitted by current and older whisper.cpp binaries. */
export function normalizeWhisperCppTranscript(payload: unknown, language?: string): Pick<LocalAsrTranscribeResponse, "transcript" | "wordTiming"> {
  const root = object(payload);
  const raw = root && Array.isArray(root.transcription)
    ? root.transcription
    : root && Array.isArray(root.segments)
      ? root.segments
      : Array.isArray(payload) ? payload : [];
  const normalized = raw.map(cue).filter((item): item is { cue: LocalAsrCue; completeWords: boolean } => item !== null);
  const detected = root?.language ?? object(root?.result)?.language;
  const transcript = {
    version: 1 as const,
    ...(language ?? (typeof detected === "string" ? detected : undefined) ? { language: language ?? String(detected) } : {}),
    cues: normalized.map((item) => item.cue).sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs),
  };
  return {
    transcript,
    wordTiming: normalized.length > 0 && normalized.every((item) => item.completeWords) ? "complete" : "missing",
  };
}

function outputPath(dir: string): string {
  return join(dir, "transcript.json");
}

function whisperLanguage(language?: string): string {
  return language ? language.toLowerCase().split("-")[0]! : "auto";
}

export class LocalSpeechService {
  private readonly deps: LocalAsrDeps;
  private readonly active = new Map<string, { controller: AbortController; model: string | null }>();

  constructor(deps: LocalAsrDeps) {
    this.deps = deps;
  }

  async status(): Promise<LocalAsrStatus> {
    const model = typeof this.deps.model === "function" ? await this.deps.model() : this.deps.model;
    const isTinyAsr = model !== null && isTinyAsrModel(model);
    const helper = isTinyAsr ? this.deps.tinyAsrHelper : this.deps.helper;
    const noModel = "No speech model is installed. Install one in Settings > Local speech.";
    const reason = !model
      ? noModel
      : !helper
        ? "Local ASR helper is not configured."
        : !existsSync(helper)
          ? "Local ASR helper is missing."
          : !existsSync(model) ? noModel : undefined;
    return {
      available: reason === undefined,
      engine: isTinyAsr ? "tinyasr" : "whisper.cpp",
      helper: helper ?? null,
      model: model ?? null,
      device: isTinyAsr ? "cpu" : this.deps.device ?? "unknown",
      ...(reason ? { reason } : {}),
    };
  }

  async transcribe(request: LocalAsrTranscribeRequest): Promise<LocalAsrTranscribeResponse> {
    if (!(request.bytes instanceof Uint8Array) || request.bytes.byteLength === 0 || request.bytes.byteLength > LOCAL_ASR_MAX_AUDIO_BYTES) {
      throw new Error("Local ASR audio must be a non-empty file no larger than 200 MiB.");
    }
    const extension = AUDIO_EXTENSIONS[request.mediaType];
    if (!extension) throw new Error(`Local ASR does not support media type ${request.mediaType}.`);
    const requestId = request.requestId || randomUUID();
    if (this.active.has(requestId)) throw new Error("This local ASR request is already running.");
    const controller = new AbortController();
    const active = { controller, model: null as string | null };
    this.active.set(requestId, active);
    let dir: string | undefined;
    try {
      const status = await this.status();
      controller.signal.throwIfAborted();
      if (!status.helper || !status.model || !status.available || !existsSync(status.model)) {
        throw new Error(status.reason ?? "No speech model is installed. Install one in Settings > Local speech.");
      }
      if (request.expectedModel !== undefined && request.expectedModel !== status.model) {
        throw new Error("The selected speech model changed. Run transcription again.");
      }
      active.model = resolve(status.model);
      dir = await mkdtemp(join(this.deps.tmp ?? tmpdir(), "orbital-local-asr-"));
      const input = join(dir, `input.${extension}`);
      const output = outputPath(dir);
      await writeFile(input, request.bytes, { signal: controller.signal });
      // `-ojf` includes token timing and confidence data. The normal JSON
      // output only contains segment timestamps, which is insufficient for
      // caption cuts and semantic evidence at word level.
      const language = whisperLanguage(request.language);
      const isTinyAsr = status.engine === "tinyasr";
      if (isTinyAsr && extension !== "wav") throw new Error("TinyASR models need WAV audio.");
      const args = isTinyAsr
        ? [status.helper, status.model, input, output, ...(request.language ? [language] : [])]
        : ["-m", status.model, "-f", input, "-ojf", "-of", output.slice(0, -5), "--no-prints", "-l", language];
      const result = await (this.deps.run ?? run)(isTinyAsr ? process.execPath : status.helper, args, {
        timeout: TRANSCRIBE_TIMEOUT_MS,
        signal: controller.signal,
        ...(isTinyAsr ? { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } } : {}),
      });
      if (!existsSync(output)) {
        const outputText = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
        throw new Error(outputText || "The speech engine exited without producing a transcript.");
      }
      const parsed = JSON.parse(await readFile(output, "utf8")) as unknown;
      const normalized = normalizeWhisperCppTranscript(parsed, request.language ? language : undefined);
      return {
        ...normalized,
        engine: status.engine,
        model: status.model,
        device: status.device,
      };
    } catch (error) {
      if (controller.signal.aborted) throw new Error("Local ASR transcription was cancelled.");
      throw new Error(`Local ASR failed. ${errorMessage(error)}`);
    } finally {
      this.active.delete(requestId);
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }

  cancel(requestId: string): void {
    this.active.get(requestId)?.controller.abort();
  }

  isModelInUse(path: string): boolean {
    return [...this.active.values()].some(({ model }) => model === resolve(path));
  }
}

export function registerLocalAsrIpc(
  bridge: Pick<typeof mainBridge, "handle">,
  service: LocalSpeechService,
  getContents: (event: Parameters<typeof trustedSender>[0]) => WebContents | undefined,
  appUrl: string,
): void {
  const authorize = (event: Parameters<typeof trustedSender>[0]) => {
    if (!trustedSender(event, getContents(event), appUrl)) throw new Error("Untrusted local ASR request");
  };
  bridge.handle(MAIN_CHANNELS.LOCAL_ASR_STATUS, (request, event) => {
    authorize(event);
    if (request !== undefined) throw new Error("Invalid local ASR status request");
    return service.status();
  });
  bridge.handle(MAIN_CHANNELS.LOCAL_ASR_TRANSCRIBE, async (request, event) => {
    authorize(event);
    if (!request || !(request.bytes instanceof Uint8Array) || typeof request.mediaType !== "string" ||
        (request.language !== undefined && typeof request.language !== "string") ||
        (request.diarize !== undefined && typeof request.diarize !== "boolean") ||
        (request.requestId !== undefined && (typeof request.requestId !== "string" || !request.requestId)) ||
        (request.expectedModel !== undefined && typeof request.expectedModel !== "string")) {
      throw new Error("Invalid local ASR request");
    }
    return service.transcribe(request);
  });
  bridge.handle(MAIN_CHANNELS.LOCAL_ASR_CANCEL, (request, event) => {
    authorize(event);
    if (!request || typeof request.requestId !== "string" || !request.requestId) throw new Error("Invalid local ASR cancellation request");
    service.cancel(request.requestId);
  });
}

