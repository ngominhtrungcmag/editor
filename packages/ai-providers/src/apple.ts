/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { randomUUID } from "node:crypto";
import { providerCatalog } from "./catalog.js";
import type { InputImage } from "./catalog.js";
import { ProviderError } from "./errors.js";
import { imageOutput, MAX_MEDIA_BYTES } from "./media.js";
import type { ProviderAdapter } from "./types.js";
import { boundedText, generationInput, inputImages, object, option } from "./validation.js";

const provider = "apple";
const [speech, upscale] = providerCatalog.apple.models;
const { id: model, input: fields } = speech;
const text = new TextDecoder();

/** Speaks `text` in `language` on this Mac and returns WAV bytes; throws ProviderError. Supplied by the desktop app. */
export type AppleSpeak = (text: string, language: string, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;
/** Upscales one image by `scale` on this Mac and returns PNG bytes; throws ProviderError. Supplied by the desktop app. */
export type AppleUpscale = (image: InputImage, scale: number, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;

// Keyless and on-device: nothing here reads a credential or the network.
export function appleAdapter(speak: AppleSpeak, upscaleImage?: AppleUpscale): ProviderAdapter {
  return {
    async validateCredential() {
      return "unavailable";
    },
    async submit(raw, options) {
      if (object(raw)?.model === upscale.id) {
        if (!upscaleImage) throw new ProviderError("unavailable");
        const input = generationInput(raw, upscale.id, upscale.input);
        const [image] = inputImages(input.images, upscale.input.images);
        const scale = input.scale === undefined ? upscale.input.scale.default : input.scale;
        if (!upscale.input.scale.values.some((value) => value === scale)) throw new ProviderError("invalid-input");
        const bytes = await upscaleImage(image!, scale as number, options.signal);
        return {
          provider,
          model: upscale.id,
          id: `apple:${randomUUID()}`,
          status: "completed",
          outputs: [imageOutput(bytes, "png")],
        };
      }
      const input = generationInput(raw, model, fields);
      const prompt = boundedText(input.prompt, fields.prompt.maxLength);
      const bytes = await speak(prompt, option(input.voice, fields.voice), options.signal);
      if (
        bytes.byteLength < 44 ||
        text.decode(bytes.subarray(0, 4)) !== "RIFF" ||
        text.decode(bytes.subarray(8, 12)) !== "WAVE"
      )
        throw new ProviderError("invalid-response");
      if (bytes.byteLength > MAX_MEDIA_BYTES) throw new ProviderError("response-too-large");
      return { provider, model, id: `apple:${randomUUID()}`, status: "completed", outputs: [{ mediaType: "audio/wav", bytes }] };
    },
    async poll(job) {
      if (job?.provider !== provider) throw new ProviderError("invalid-input");
      throw new ProviderError("unavailable");
    },
    async cancel(job) {
      if (job?.provider !== provider) throw new ProviderError("invalid-input");
      return "unavailable";
    },
  };
}
