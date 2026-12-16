/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { APPLE_OFF, appleCan, appleTranscribe } from "@/lib/apple-ai";
import { isTauriDesktop } from "@/lib/tauri-desktop";
import { CLOUD_OFF, byokOnly } from "@/lib/byok-mode";
import { DapiError } from "@diffusionstudio/dapi";
import { jobFailure, runJob } from "@/lib/jobs";
import { sha256, uploadFile } from "@/lib/uploads";
import { requireAssetType, resolveAsset } from "../lib/assets";
import { audioFile } from "../lib/audio";
import { checkTauriAudio, readTauriAudioResult } from "../lib/transfer-limit";
import { apiError, requireSignIn } from "../lib/remote";

import type { Transcript } from "@diffusionstudio/api-contract";
import type { ToolHandler } from "../handler";

/** Transcripts by the sha256 of the audio sent, for this app session: asking again costs nothing. */
const transcripts = new Map<string, Promise<Transcript>>();

const appleTranscripts = new Map<string, Transcript>();
const pendingAppleTranscripts = new Map<string, Promise<Transcript>>();
const MAX_APPLE_TRANSCRIPTS = 16;

/** Transcribes the asset's audio; the main process writes the transcript to its file. */
export const transcribe: ToolHandler<"transcribe"> = async ({ path }, ctx) => {
  const apple = byokOnly();
  if (apple && isTauriDesktop()) throw new DapiError("unsupported", "Apple transcription is available from the editor. Tauri private agents do not have Apple access.");
  if (apple && !appleCan("transcribe")) throw new DapiError("unsupported", `${CLOUD_OFF} ${APPLE_OFF}`);
  const asset = await resolveAsset(ctx, path);
  requireAssetType(asset, ["AUDIO", "VIDEO"], "a video or audio asset");
  if (!apple) await requireSignIn();

  const audio = await audioFile(asset);
  checkTauriAudio(audio);
  ctx.signal.throwIfAborted();
  const audioHash = await sha256(audio);
  if (apple) {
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
    const job = await runJob({ model: "universal-3.5-pro", audio: await uploadFile(audio) }, () => {}, signal);
    if (job.status !== "succeeded") throw new Error(jobFailure(job));

    const [file] = job.assets;
    if (!file) throw new Error("The transcription returned nothing.");
    const response = await fetch(file.url, { signal });
    if (!response.ok) throw new Error(`Could not download the transcript (${response.status})`);
    return (isTauriDesktop() ? JSON.parse(await readTauriAudioResult(response)) : await response.json()) as Transcript;
  } catch (error) {
    throw apiError(error);
  }
}
