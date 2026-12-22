/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export type CaptionWord = { text: string; startMs: number; endMs: number; confidence?: number };
export type CaptionCue = { id: string; startMs: number; endMs: number; text: string; speaker?: string; words?: CaptionWord[] };
export type TranscriptModel = { version: 1; language?: string; cues: CaptionCue[] };

export type VoiceStudioWordTiming = "complete" | "missing";

export type VoiceStudioTranscript = {
  transcript: TranscriptModel;
  wordTiming: VoiceStudioWordTiming;
};

export type VoiceStudioAudioType = "audio/wav" | "audio/ogg" | "audio/opus";

export type VoiceStudioAudioAsset = {
  bytes: Uint8Array<ArrayBuffer>;
  mediaType: VoiceStudioAudioType;
  extension: "wav" | "ogg" | "opus";
  suggestedName: string;
};

export type VoiceStudioMcpCall = (method: string, arguments_: Record<string, unknown>) => Promise<unknown>;

export type VoiceStudioSpeechClient = {
  transcribe(input: { path: string; language?: string; diarize?: boolean }): Promise<VoiceStudioTranscript>;
  listVoices(input?: { capability?: string }): Promise<unknown>;
  generateSpeech(input: { text: string; voice?: string; format?: VoiceStudioAudioType; model?: string }): Promise<VoiceStudioAudioAsset>;
};

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function seconds(value: unknown): number | undefined {
  const n = number(value);
  return n === undefined ? undefined : n > 10_000 ? n / 1_000 : n;
}

function timeSeconds(record: Record<string, unknown>, secondKeys: string[], millisecondKeys: string[]): number | undefined {
  for (const key of secondKeys) {
    const value = seconds(record[key]);
    if (value !== undefined) return value;
  }
  for (const key of millisecondKeys) {
    const value = number(record[key]);
    if (value !== undefined) return value / 1_000;
  }
  return undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeWord(value: unknown, fallbackStart: number, fallbackEnd: number): CaptionWord | null {
  const data = object(value);
  if (!data) return null;
  const content = text(data.text ?? data.word ?? data.token);
  if (!content) return null;
  const start = timeSeconds(data, ["start", "startTime", "start_time"], ["startMs"]);
  const end = timeSeconds(data, ["end", "endTime", "end_time"], ["endMs"]);
  return {
    text: content,
    startMs: Math.round((start ?? fallbackStart) * 1000),
    endMs: Math.round((end ?? fallbackEnd) * 1000),
    ...(typeof data.confidence === "number" ? { confidence: data.confidence } : {}),
  };
}

function normalizeSegment(value: unknown, index: number): { cue: CaptionCue; completeWords: boolean } | null {
  const data = object(value);
  if (!data) return null;
  const content = text(data.text ?? data.transcript ?? data.content);
  const rawWords = Array.isArray(data.words) ? data.words : undefined;
  const start = timeSeconds(data, ["start", "startTime", "start_time"], ["startMs"]) ?? 0;
  const end = timeSeconds(data, ["end", "endTime", "end_time"], ["endMs"]) ?? start;
  const words = rawWords?.map((word) => normalizeWord(word, start, end)).filter((word): word is CaptionWord => word !== null);
  const cue: CaptionCue = {
    id: text(data.id) || `voicestudio-${index + 1}`,
    startMs: Math.max(0, Math.round(start * 1000)),
    endMs: Math.max(0, Math.round(end * 1000)),
    text: content,
    ...(text(data.speaker ?? data.speakerId) ? { speaker: text(data.speaker ?? data.speakerId) } : {}),
    ...(words && words.length > 0 ? { words } : {}),
  };
  return { cue, completeWords: Boolean(rawWords && rawWords.length > 0 && words && words.length === rawWords.length) };
}

/** Normalize VoiceStudio transcript payloads without inventing word timing. */
export function normalizeVoiceStudioTranscript(payload: unknown, language?: string): VoiceStudioTranscript {
  const root = object(payload);
  const rawSegments = Array.isArray(payload) ? payload : root && Array.isArray(root.segments) ? root.segments : root && Array.isArray(root.cues) ? root.cues : [];
  const normalized = rawSegments.map(normalizeSegment).filter((item): item is { cue: CaptionCue; completeWords: boolean } => item !== null);
  const transcript: TranscriptModel = {
    version: 1,
    ...(language === undefined ? {} : { language }),
    cues: normalized.map((item) => item.cue).sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs),
  };
  return {
    transcript,
    wordTiming: normalized.length > 0 && normalized.every((item) => item.completeWords) ? "complete" : "missing",
  };
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length) throw new Error("VoiceStudio returned an empty audio asset");
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) as Uint8Array<ArrayBuffer>;
}

function mediaType(value: unknown): VoiceStudioAudioType {
  if (value === "audio/wav" || value === "audio/ogg" || value === "audio/opus") return value;
  if (value === "wav" || value === "audio/x-wav") return "audio/wav";
  if (value === "ogg") return "audio/ogg";
  if (value === "opus") return "audio/opus";
  throw new Error("VoiceStudio returned an unsupported audio format");
}

function audioAsset(payload: unknown, requestedFormat?: VoiceStudioAudioType): VoiceStudioAudioAsset {
  const data = object(payload);
  const source = object(data?.result) ?? object(data?.audio) ?? data;
  const type = mediaType(source?.mediaType ?? source?.mimeType ?? source?.format ?? requestedFormat);
  const encoded = source?.base64 ?? source?.data;
  const bytes = encoded instanceof Uint8Array ? encoded as Uint8Array<ArrayBuffer> : typeof encoded === "string" ? decodeBase64(encoded) : null;
  if (!bytes) throw new Error("VoiceStudio response did not contain audio bytes");
  const extension = type === "audio/wav" ? "wav" : type === "audio/ogg" ? "ogg" : "opus";
  return { bytes, mediaType: type, extension, suggestedName: `voicestudio-output.${extension}` };
}

/** Create typed calls over an injected MCP transport. The transport owns credentials and logging. */
export function createVoiceStudioSpeechClient(call: VoiceStudioMcpCall): VoiceStudioSpeechClient {
  return {
    async transcribe(input) {
      return normalizeVoiceStudioTranscript(await call("transcribe", input), input.language);
    },
    listVoices(input = {}) {
      return call("list_voices", input);
    },
    async generateSpeech(input) {
      return audioAsset(await call("generate_speech", input), input.format);
    },
  };
}
