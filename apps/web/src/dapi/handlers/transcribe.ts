/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { APPLE_OFF, appleCan, appleTranscribe } from "@/lib/apple-ai";
import { isLegacyDesktop } from "@/lib/desktop";
import { CLOUD_OFF, byokOnly, readLocalSpeech } from "@/lib/byok-mode";
import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { mainBridge } from "@/lib/ipc";
import { localTranscribe } from "@/lib/local-asr";
import { DapiError } from "@orbital/dapi";
import { jobFailure, runJob } from "@/lib/jobs";
import { sha256, uploadFile } from "@/lib/uploads";
import { requireAssetType, resolveAsset } from "../lib/assets";
import { audioFile } from "../lib/audio";
import { checkLegacyAudio, readLegacyAudioResult } from "../lib/transfer-limit";
import { apiError, requireSignIn } from "../lib/remote";

import type { Transcript } from "@diffusionstudio/api-contract";
import type { ToolHandler } from "../handler";

/** Transcripts by the sha256 of the audio sent, for this app session: asking again costs nothing. */
const transcripts = new Map<string, Promise<Transcript>>();

const appleTranscripts = new Map<string, Transcript>();
const pendingAppleTranscripts = new Map<string, Promise<Transcript>>();
const MAX_APPLE_TRANSCRIPTS = 16;
const localTranscripts = new Map<string, Transcript>();
const pendingLocalTranscripts = new Map<string, Promise<Transcript>>();
const MAX_LOCAL_TRANSCRIPTS = 16;

/** Transcribes the asset's audio; the main process writes the transcript to its file. */
export const transcribe: ToolHandler<"transcribe"> = async ({ path }, ctx) => {
  const apple = byokOnly();
  const local = await readLocalSpeech();
  if (apple && !local && isLegacyDesktop()) throw new DapiError("unsupported", "Apple transcription is available from the editor. Legacy private agents do not have Apple access.");
  if (apple && !local && !appleCan("transcribe")) throw new DapiError("unsupported", `${CLOUD_OFF} ${APPLE_OFF}`);
  if (local && isLegacyDesktop()) throw new DapiError("unsupported", "Embedded local transcription is available from the Electron editor.");
  const asset = await resolveAsset(ctx, path);
  requireAssetType(asset, ["AUDIO", "VIDEO"], "a video or audio asset");
  if (!apple && !local) await requireSignIn();

  const audio = await audioFile(asset);
  checkLegacyAudio(audio);
  ctx.signal.throwIfAborted();
  const audioHash = await sha256(audio);
  if (apple && !local) {
    const locale = globalThis.navigator?.language;
    const key = JSON.stringify([audioHash, audio.type, locale]);
    const cached = appleTranscripts.get(key);
    if (cached) return { segments: cached };

    let transcript = pendingAppleTranscripts.get(key);
    if (!transcript) {
      transcript = appleTranscribe(audio).then((segments) => {
        appleTranscripts.set(key, segments);
        const oldest = appleTranscripts.keys().next();
        if (appleTranscripts.size > MAX_APPLE_TRANSCRIPTS && !oldest.done) appleTranscripts.delete(oldest.value);
        return segments;
      }).finally(() => pendingAppleTranscripts.delete(key));
      pendingAppleTranscripts.set(key, transcript);
    }
    return { segments: await transcript };
  }
  if (local) {
    const { available, model, reason } = await mainBridge.call(MAIN_CHANNELS.LOCAL_ASR_STATUS, undefined);
    ctx.signal.throwIfAborted();
    if (!available || !model) throw new DapiError("unsupported", reason ?? "The speech engine is unavailable.");
    const key = JSON.stringify([audioHash, audio.type, model]);
    const cached = localTranscripts.get(key);
    if (cached) return { segments: cached };

    let transcript = pendingLocalTranscripts.get(key);
    if (!transcript) {
      transcript = localTranscribe(audio, { signal: ctx.signal, expectedModel: model })
        .then((segments) => {
          if (!segments.some((segment) => segment.words.length > 0 || segment.text.trim())) {
            throw new Error("No speech detected: the local ASR returned an empty transcript.");
          }
          localTranscripts.set(key, segments);
          const oldest = localTranscripts.keys().next();
          if (localTranscripts.size > MAX_LOCAL_TRANSCRIPTS && !oldest.done) localTranscripts.delete(oldest.value);
          return segments;
        })
        .finally(() => pendingLocalTranscripts.delete(key));
      pendingLocalTranscripts.set(key, transcript);
    }
    return { segments: await transcript };
  }
  let transcript = transcripts.get(audioHash);
  if (!transcript) {
    transcript = transcribeOnApi(audio, ctx.signal);
    transcripts.set(audioHash, transcript);
    transcript.catch(() => transcripts.delete(audioHash));
  }

  const segments = await transcript;
  if (!segments.some((segment) => segment.words.length > 0)) {
    throw new Error("No speech detected: the audio does not appear to contain recognizable speech.");
  }
  return { segments };
};

/** `audio` uploaded and transcribed; aborting `signal` cancels the job. */
async function transcribeOnApi(audio: Blob, signal: AbortSignal): Promise<Transcript> {
  try {
    if (await readLocalSpeech()) throw new DapiError("unsupported", "Local speech was enabled. Run transcription again to transcribe on this computer.");
    signal.throwIfAborted();
    const job = await runJob({ model: "universal-3.5-pro", audio: await uploadFile(audio) }, () => {}, signal);
    if (job.status !== "succeeded") throw new Error(jobFailure(job));

    const [file] = job.assets;
    if (!file) throw new Error("The transcription returned nothing.");
    const response = await fetch(file.url, { signal });
    if (!response.ok) throw new Error(`Could not download the transcript (${response.status})`);
    return (isLegacyDesktop() ? JSON.parse(await readLegacyAudioResult(response)) : await response.json()) as Transcript;
  } catch (error) {
    throw apiError(error);
  }
}
