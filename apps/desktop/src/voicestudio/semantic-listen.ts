/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { AiSourceId } from "@orbital/ai-providers/source";
import type { VoiceStudioTranscript, TranscriptModel } from "./speech";

export type SemanticListenSource = Exclude<AiSourceId, "orbital-cloud">;
export type SemanticListenEvidence = {
  startMs: number;
  endMs: number;
  speaker?: string;
  quote?: string;
};

export type SemanticListenResult = {
  answer: string;
  evidence: SemanticListenEvidence[];
  evidenceStatus: "present" | "none";
  source: SemanticListenSource;
  provider: string;
  transcript: TranscriptModel;
  wordTiming: VoiceStudioTranscript["wordTiming"];
};

export type SemanticListenRequest = {
  path: string;
  question: string;
  source: SemanticListenSource;
  provider: string;
  rawAudio?: boolean;
};

export type SemanticListenTranscriber = (path: string) => Promise<VoiceStudioTranscript>;
export type SemanticListenLlm = (input: {
  question: string;
  transcript: TranscriptModel;
  source: SemanticListenSource;
  provider: string;
  rawAudioPath?: string;
}) => Promise<unknown>;

export class SemanticListenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SemanticListenError";
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function nonNegativeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function timestampMs(data: Record<string, unknown>, millisecondsKey: string, secondsKey: string): number | null {
  const milliseconds = nonNegativeNumber(data[millisecondsKey]);
  if (milliseconds !== null) return milliseconds;
  const seconds = nonNegativeNumber(data[secondsKey]);
  return seconds === null ? null : seconds * 1_000;
}

function normalizeEvidence(value: unknown, durationMs?: number): SemanticListenEvidence[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new SemanticListenError("Semantic listen returned invalid evidence. Ask the selected LLM for timestamped evidence.");
  return value.map((item) => {
    const data = record(item);
    const startMs = data ? timestampMs(data, "startMs", "start") : null;
    const endMs = data ? timestampMs(data, "endMs", "end") : null;
    if (startMs === null || endMs === null || endMs < startMs) {
      throw new SemanticListenError("Semantic listen returned an invalid evidence range. Evidence must include non-negative start and end timestamps.");
    }
    if (durationMs !== undefined && endMs > durationMs) {
      throw new SemanticListenError("Semantic listen returned evidence outside the transcript duration.");
    }
    const speaker = data?.speaker;
    const quote = data?.quote;
    return {
      startMs,
      endMs,
      ...(typeof speaker === "string" && speaker.trim() ? { speaker: speaker.trim() } : {}),
      ...(typeof quote === "string" && quote.trim() ? { quote: quote.trim() } : {}),
    };
  });
}

function parseAnswer(value: unknown, durationMs?: number): { answer: string; evidence: SemanticListenEvidence[] } {
  const data = record(value);
  const answer = typeof value === "string" ? value.trim() : typeof data?.answer === "string" ? data.answer.trim() : "";
  if (!answer) throw new SemanticListenError("Semantic listen returned no answer. Ask the selected LLM to answer the question from the transcript.");
  return { answer, evidence: normalizeEvidence(data?.evidence ?? data?.timestamps, durationMs) };
}

/**
 * Run semantic audio analysis without a native semantic_listen assumption.
 * Transcription always happens first and the selected local/BYOK LLM receives
 * the transcript unless the user explicitly opts into raw audio.
 */
export async function runSemanticListen(
  request: SemanticListenRequest,
  transcribe: SemanticListenTranscriber,
  askLlm: SemanticListenLlm,
): Promise<SemanticListenResult> {
  if (!request.path || !request.question.trim()) throw new SemanticListenError("Semantic listen needs an audio path and question.");
  if (request.source !== "voicestudio-local" && request.source !== "byok") {
    throw new SemanticListenError("Semantic listen requires an explicit local or BYOK source. Orbital Cloud fallback is disabled.");
  }
  if (!request.provider.trim()) throw new SemanticListenError("Choose the local or BYOK LLM provider before running semantic listen.");
  let transcript: VoiceStudioTranscript;
  try {
    transcript = await transcribe(request.path);
  } catch (error) {
    throw new SemanticListenError(`Transcription failed. Check the local ASR engine or selected provider and retry. ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!transcript.transcript.cues.length) throw new SemanticListenError("Transcription returned no speech. Try another audio segment or a different selected provider.");

  let parsed: { answer: string; evidence: SemanticListenEvidence[] };
  try {
    const durationMs = transcript.transcript.cues.reduce((max, cue) => Math.max(max, cue.endMs), 0);
    parsed = parseAnswer(await askLlm({
      question: request.question,
      transcript: transcript.transcript,
      source: request.source,
      provider: request.provider,
      ...(request.rawAudio ? { rawAudioPath: request.path } : {}),
    }), durationMs);
  } catch (error) {
    if (error instanceof SemanticListenError) throw error;
    throw new SemanticListenError(`The selected ${request.source} LLM is unavailable. Enable it or choose another explicit provider. ${error instanceof Error ? error.message : String(error)}`);
  }

  return {
    answer: parsed.answer,
    evidence: parsed.evidence,
    evidenceStatus: parsed.evidence.length ? "present" : "none",
    source: request.source,
    provider: request.provider,
    wordTiming: transcript.wordTiming,
    transcript: transcript.transcript,
  };
}
