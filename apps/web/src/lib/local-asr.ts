/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { LOCAL_ASR_MAX_AUDIO_BYTES, MAIN_CHANNELS } from "@desktop-host/main-channels";
import { mainBridge } from "./ipc";
import { BlobSource, BufferTarget, Conversion, Input, Output, WavOutputFormat, ALL_FORMATS } from "mediabunny";

import type { Transcript } from "@diffusionstudio/api-contract";
import type { LocalAsrTranscribeRequest, LocalAsrTranscribeResponse } from "@desktop-host/main-channels";

export type LocalAsrResponse = LocalAsrTranscribeResponse;
type LocalAsrOptions = Pick<LocalAsrTranscribeRequest, "language" | "diarize" | "expectedModel"> & { signal?: AbortSignal };

async function toWhisperWav(file: Blob, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted();
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file, { useStreamReader: false }) });
  const dispose = () => input.dispose();
  signal?.addEventListener("abort", dispose, { once: true });
  try {
    const target = new BufferTarget();
    const conversion = await Conversion.init({
      input,
      output: new Output({ format: new WavOutputFormat(), target }),
      tracks: "primary",
      video: { discard: true },
      audio: { numberOfChannels: 1, sampleRate: 16_000, sampleFormat: "s16", codec: "pcm-s16", forceTranscode: true },
      tags: {},
      showWarnings: false,
    });
    signal?.throwIfAborted();
    if (!conversion.isValid) throw new Error("The file has no readable audio track.");
    target.onwrite = (_start, end) => {
      if (end > LOCAL_ASR_MAX_AUDIO_BYTES) throw new Error("The converted WAV exceeds the 200 MiB limit. Transcribe a shorter clip.");
    };
    const abort = () => { void conversion.cancel().catch(() => {}); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      await conversion.execute();
      signal?.throwIfAborted();
      if (!target.buffer) throw new Error("No WAV was produced.");
      return new Uint8Array(target.buffer);
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(`Could not convert audio for local transcription: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    signal?.removeEventListener("abort", dispose);
    input.dispose();
  }
}

function toTranscript(response: LocalAsrResponse): Transcript {
  return response.transcript.cues
    .filter((cue) => cue.text.trim())
    .map((cue) => ({
      text: cue.text.trim(),
      words: (cue.words ?? [])
        .filter((word) => word.text.trim())
        .map((word) => ({
          text: word.text.trim(),
          start: word.startMs / 1000,
          end: word.endMs / 1000,
        })),
    }));
}

/** Run the embedded ASR helper through the trusted Electron main bridge. */
export async function localTranscribe(file: Blob, options: LocalAsrOptions = {}): Promise<Transcript> {
  return toTranscript(await localTranscribeDetailed(file, options));
}

/** Run local ASR while retaining cue timings and engine metadata. */
export async function localTranscribeDetailed(file: Blob, { signal, ...options }: LocalAsrOptions = {}): Promise<LocalAsrResponse> {
  const bytes = await toWhisperWav(file, signal);
  signal?.throwIfAborted();
  const requestId = crypto.randomUUID();
  const abort = Promise.withResolvers<never>();
  const cancel = () => {
    void mainBridge.call(MAIN_CHANNELS.LOCAL_ASR_CANCEL, { requestId }).catch(() => {});
    abort.reject(signal?.reason);
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const request = mainBridge.call(MAIN_CHANNELS.LOCAL_ASR_TRANSCRIBE, {
      ...options,
      bytes,
      mediaType: "audio/wav",
      requestId,
    });
    const response = await Promise.race([request, abort.promise]);
    signal?.throwIfAborted();
    if (!response?.transcript || !Array.isArray(response.transcript.cues)) {
      throw new Error("Local ASR returned an invalid transcript.");
    }
    return response;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

