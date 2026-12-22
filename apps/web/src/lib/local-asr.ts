/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { mainBridge } from "./ipc";

import type { Transcript } from "@diffusionstudio/api-contract";
import type { LocalAsrTranscribeResponse } from "@desktop-host/main-channels";

export type LocalAsrResponse = LocalAsrTranscribeResponse;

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
export async function localTranscribe(file: Blob, options: {
  language?: string;
  diarize?: boolean;
  signal?: AbortSignal;
} = {}): Promise<Transcript> {
  return toTranscript(await localTranscribeDetailed(file, options));
}

/** Run local ASR while retaining cue timings and engine metadata. */
export async function localTranscribeDetailed(file: Blob, options: {
  language?: string;
  diarize?: boolean;
  signal?: AbortSignal;
} = {}): Promise<LocalAsrResponse> {
  options.signal?.throwIfAborted();
  const requestId = crypto.randomUUID();
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    void mainBridge.call(MAIN_CHANNELS.LOCAL_ASR_CANCEL, { requestId }).catch(() => {});
  };
  options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const request = mainBridge.call(MAIN_CHANNELS.LOCAL_ASR_TRANSCRIBE, {
      bytes: new Uint8Array(await file.arrayBuffer()),
      mediaType: file.type || "audio/ogg",
      ...(options.language ? { language: options.language } : {}),
      ...(options.diarize === undefined ? {} : { diarize: options.diarize }),
      requestId,
    }) as Promise<LocalAsrResponse>;
    const abort = options.signal
      ? new Promise<never>((_, reject) => options.signal!.addEventListener("abort", () => reject(new DOMException("The transcription was cancelled", "AbortError")), { once: true }))
      : null;
    const response = await (abort ? Promise.race([request, abort]) : request);
    if (cancelled) throw new DOMException("The transcription was cancelled", "AbortError");
    options.signal?.throwIfAborted();
    if (!response?.transcript || !Array.isArray(response.transcript.cues)) {
      throw new Error("Local ASR returned an invalid transcript.");
    }
    return response;
  } finally {
    options.signal?.removeEventListener("abort", cancel);
  }
}

