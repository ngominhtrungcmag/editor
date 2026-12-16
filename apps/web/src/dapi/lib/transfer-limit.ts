/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { DapiError } from "@diffusionstudio/dapi";
import { isTauriDesktop } from "@/lib/tauri-desktop";

export const TAURI_MEDIA_BYTES = 4 * 1024 * 1024;

export function checkTauriAudio(audio: Blob): void {
  if (isTauriDesktop() && audio.size > TAURI_MEDIA_BYTES) {
    throw new DapiError("unsupported", "The extracted audio exceeds the 4 MiB transfer limit.");
  }
}

export async function readTauriAudioResult(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  let bytes = 0;
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > TAURI_MEDIA_BYTES) {
        await reader.cancel().catch(() => {});
        throw new DapiError("unsupported", "The audio result exceeds the 4 MiB transfer limit.");
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}
