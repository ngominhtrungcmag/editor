/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { randomUUID } from "node:crypto";
import { providerCatalog } from "./catalog.js";
import { ProviderError } from "./errors.js";
import { type HttpRequest, readBytes, readJson, requireSuccess } from "./http.js";
import { MAX_MEDIA_BYTES, mp3Output } from "./media.js";
import type { ProviderAdapter } from "./types.js";
import { boundedText, flag, generationInput, object, option, providerKey, ranged } from "./validation.js";

const provider = "elevenlabs";
const [speech, music, sfxV3, sfxV2] = providerCatalog.elevenlabs.models;
const { id: model, input: fields } = speech;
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
      // Validate the whole request before the paid call; each model is one POST that answers with MP3 bytes.
      const kind = object(raw)?.model;
      let url: string;
      let body: Record<string, unknown>;
      if (kind === music.id) {
        const input = generationInput(raw, music.id, music.input);
        const seconds = ranged(input.duration, music.input.duration);
        url = `${api}/music?output_format=mp3_44100_128`;
        body = {
          prompt: boundedText(input.prompt, music.input.prompt.maxLength),
          model_id: music.id,
          ...(seconds === undefined ? {} : { music_length_ms: Math.round(seconds * 1000) }),
        };
      } else if (kind === sfxV3.id || kind === sfxV2.id) {
        const sfx = kind === sfxV3.id ? sfxV3 : sfxV2;
        const input = generationInput(raw, sfx.id, sfx.input);
        const seconds = ranged(input.duration, sfx.input.duration);
        url = `${api}/sound-generation?output_format=mp3_44100_128`;
        body = {
          text: boundedText(input.prompt, sfx.input.prompt.maxLength),
          model_id: sfx.id,
          ...(seconds === undefined ? {} : { duration_seconds: seconds }),
          ...(flag(input.loop) ? { loop: true } : {}),
        };
      } else {
        const input = generationInput(raw, model, fields);
        url = `${api}/text-to-speech/${VOICE_IDS[option(input.voice, fields.voice)]}?output_format=mp3_44100_128`;
        body = { text: boundedText(input.prompt, fields.prompt.maxLength), model_id: model };
      }
      return request(
        url,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "audio/mpeg", "xi-api-key": key },
          body: JSON.stringify(body),
          signal: options.signal,
        },
        async (response, signal) => {
          requireSuccess(response);
          return {
            provider,
            model: kind as typeof speech.id | typeof music.id | typeof sfxV2.id | typeof sfxV3.id,
            id: `elevenlabs:${randomUUID()}`,
            status: "completed",
            outputs: [mp3Output(await readBytes(response, signal, MAX_MEDIA_BYTES))],
          };
        },
      );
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
