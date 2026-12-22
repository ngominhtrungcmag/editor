/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { DapiError } from "@orbital/dapi";
import { isLegacyDesktop } from "@/lib/desktop";
import { currentAiSource, localOnly } from "@/lib/byok-mode";
import { localTranscribeDetailed } from "@/lib/local-asr";
import { runSemanticListen } from "../../../../desktop/src/voicestudio/semantic-listen";
import { requireAssetType, resolveAsset } from "../lib/assets";
import { audioFile } from "../lib/audio";

import type { SemanticListenLlm } from "../../../../desktop/src/voicestudio/semantic-listen";
import type { ToolHandler } from "../handler";

/** Injected by the desktop provider layer. It must target the explicit source. */
let llm: SemanticListenLlm = async () => {
  throw new Error("No local semantic language model is configured. Enable a local model or an explicit BYOK provider.");
};

export function setSemanticListenLlm(adapter: SemanticListenLlm): void {
  llm = adapter;
}

export const semanticListen: ToolHandler<"semantic_listen"> = async (request, ctx) => {
  if (isLegacyDesktop()) throw new DapiError("unsupported", "Semantic listen is available from the Electron editor.");
  if (!localOnly()) throw new DapiError("unsupported", "Enable Local speech in Settings before using semantic listen.");
  const selectedSource = request.source === "voicestudio-local" ? (localOnly() ? request.source : currentAiSource()) : currentAiSource();
  if (selectedSource !== request.source) {
    throw new DapiError("unsupported", request.source === "voicestudio-local"
      ? "Enable Local speech in Settings before using semantic listen."
      : `Semantic listen source is ${currentAiSource()}. Select ${request.source} explicitly in Settings > AI source first.`);
  }
  const asset = await resolveAsset(ctx, request.path);
  requireAssetType(asset, ["AUDIO", "VIDEO"], "a video or audio asset");
  const audio = await audioFile(asset);
  const locale = globalThis.navigator?.language;
  const result = await runSemanticListen(
    {
      path: request.path,
      question: request.question,
      source: request.source,
      provider: request.provider,
      rawAudio: request.rawAudio,
    },
    async () => {
      const response = await localTranscribeDetailed(audio, { language: locale, signal: ctx.signal });
      return {
        transcript: {
          version: 1 as const,
          ...(response.transcript.language ? { language: response.transcript.language } : {}),
          cues: response.transcript.cues.map((cue) => ({
            id: cue.id,
            startMs: cue.startMs,
            endMs: cue.endMs,
            text: cue.text,
            ...(cue.speaker ? { speaker: cue.speaker } : {}),
            ...(cue.words ? { words: cue.words } : {}),
          })),
        },
        wordTiming: response.wordTiming,
      };
    },
    llm,
  );
  return {
    answer: result.answer,
    evidence: result.evidence,
    evidenceStatus: result.evidenceStatus,
    transcript: result.transcript,
  };
};

