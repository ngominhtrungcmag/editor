/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { randomUUID } from "node:crypto";
import { providerCatalog } from "./catalog.js";
import { ProviderError } from "./errors.js";
import { type HttpRequest, readBytes, readJson, requireSuccess } from "./http.js";
import { MAX_MEDIA_BYTES, mp3Output } from "./media.js";
import type { ProviderAdapter } from "./types.js";
import { boundedText, generationInput, object, option, providerKey } from "./validation.js";

const provider = "elevenlabs";
const { id: model, input: fields } = providerCatalog.elevenlabs.model;
const api = "https://api.elevenlabs.io/v1";

// Premade voices (GET /v1/voices); the catalog shows the names, the API takes the ids.
const VOICE_IDS: Record<(typeof fields.voice.values)[number], string> = {
  George: "JBFqnCBsd6RMkjVDRZzb",
  Sarah: "EXAVITQu4vr4xnSDxMaL",
  Daniel: "onwK4e9ZLuTAKqWW03F9",
  Alice: "Xb7hH8MSUJpSbSDYk0k2",
  Brian: "nPczCjzI2devNBz1zQrb",
  Jessica: "cgSgspJ2msm6clMCkdW9",
  Laura: "FGY2WhTYpPnrIDTdsKH5",
  Charlie: "IKne3meq5aSn9XLyUdCD",
  River: "SAz9YHcvj6GT2YYXdXww",
  Matilda: "XrExE9yKIg1WjnnlVkGX",
};

export function elevenlabsAdapter(request: HttpRequest): ProviderAdapter {
  return {
    async validateCredential(options) {
      const key = providerKey(provider, options);
      return request(
        `${api}/models`,
        { method: "GET", headers: { "xi-api-key": key }, signal: options.signal },
        async (response, signal) => {
          if (response.status === 401 || response.status === 403) return "invalid";
          requireSuccess(response);
          const models = await readJson(response, signal);
          if (!Array.isArray(models) || !models.some((entry) => object(entry)?.model_id === model))
            throw new ProviderError("invalid-response");
          return "valid";
        },
      );
    },
    async submit(raw, options) {
      const key = providerKey(provider, options);
      const input = generationInput(raw, model, fields);
      const text = boundedText(input.prompt, fields.prompt.maxLength);
      const voice = VOICE_IDS[option(input.voice, fields.voice)];
      return request(
        `${api}/text-to-speech/${voice}?output_format=mp3_44100_128`,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "audio/mpeg", "xi-api-key": key },
          body: JSON.stringify({ text, model_id: model }),
          signal: options.signal,
        },
        async (response, signal) => {
          requireSuccess(response);
          return {
            provider,
            model,
            id: `elevenlabs:${randomUUID()}`,
            status: "completed",
            outputs: [mp3Output(await readBytes(response, signal, MAX_MEDIA_BYTES))],
          };
        },
      );
    },
    async poll(job) {
      if (job?.provider !== provider || job.model !== model) throw new ProviderError("invalid-input");
      throw new ProviderError("unavailable");
    },
    async cancel(job) {
      if (job?.provider !== provider || job.model !== model) throw new ProviderError("invalid-input");
      return "unavailable";
    },
  };
}
