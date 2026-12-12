/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { randomUUID } from "node:crypto";
import { providerCatalog } from "./catalog.js";
import { ProviderError } from "./errors.js";
import { type HttpRequest, readJson, requireSuccess } from "./http.js";
import { MAX_MEDIA_BYTES, mp3Output, wavOutput } from "./media.js";
import type { ProviderAdapter } from "./types.js";
import { boundedText, generationInput, object, option, providerKey } from "./validation.js";

const provider = "google";
const { id: model, input: fields } = providerCatalog.google.models[0];
const [, music] = providerCatalog.google.models;
const api = "https://generativelanguage.googleapis.com/v1beta";

function lastAudio(body: unknown): unknown {
  const steps = object(body)?.steps;
  if (!Array.isArray(steps)) return;
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = object(steps[index]);
    if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;
    for (let partIndex = step.content.length - 1; partIndex >= 0; partIndex--) {
      const part = object(step.content[partIndex]);
      if (part?.type === "audio") return part.data;
    }
  }
}

async function invalidGoogleKey(response: Response, signal: AbortSignal): Promise<boolean> {
  if (response.status === 401 || response.status === 403) return true;
  if (response.status !== 400) return false;
  let body: unknown;
  try {
    body = await readJson(response, signal);
  } catch (error) {
    if (error instanceof ProviderError && error.code === "invalid-response") return false;
    throw error;
  }
  const details = object(object(body)?.error)?.details;
  return Array.isArray(details) && details.some((detail) => object(detail)?.reason === "API_KEY_INVALID");
}

export function googleAdapter(request: HttpRequest): ProviderAdapter {
  return {
    async validateCredential(options) {
      const key = providerKey(provider, options);
      return request(
        `${api}/models/${model}`,
        { method: "GET", headers: { "x-goog-api-key": key }, signal: options.signal },
        async (response, signal) => {
          if (await invalidGoogleKey(response, signal)) return "invalid";
          requireSuccess(response);
          if (object(await readJson(response, signal))?.name !== `models/${model}`)
            throw new ProviderError("invalid-response");
          return "valid";
        },
      );
    },
    async submit(raw, options) {
      const key = providerKey(provider, options);
      const isMusic = object(raw)?.model === music.id;
      const selectedModel = isMusic ? music.id : model;
      const input = generationInput(raw, selectedModel, isMusic ? music.input : fields);
      const prompt = boundedText(input.prompt, fields.prompt.maxLength);
      const voice = option(input.voice, fields.voice);
      const style = input.style === undefined ? undefined : boundedText(input.style, fields.style.maxLength);
      const body = JSON.stringify(isMusic ? {
        model: music.id, input: prompt, response_format: { type: "audio" },
      } : {
        model,
        input: [
          {
            type: "user_input",
            content: [
              {
                type: "text",
                text: prompt,
                ...(style === undefined ? {} : { annotations: [{ type: "speech_metadata", style }] }),
              },
            ],
          },
        ],
        response_format: { type: "audio" },
        generation_config: { speech_config: [{ voice }] },
      });
      return request(
        `${api}/interactions`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": key, ...(isMusic ? { "Api-Revision": "2026-05-20" } : {}) },
          body,
          signal: options.signal,
        },
        async (response, signal) => {
          if (await invalidGoogleKey(response, signal))
            throw new ProviderError("invalid-credential", response.status);
          requireSuccess(response);
          const json = await readJson(response, signal, Math.ceil(MAX_MEDIA_BYTES / 3) * 4 + 1024 * 1024);
          const audio = lastAudio(json);
          if (isMusic && (typeof audio !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(audio)))
            throw new ProviderError("invalid-response");
          return {
            provider,
            model: selectedModel,
            id: `google:${randomUUID()}`,
            status: "completed",
            outputs: [isMusic ? mp3Output(Buffer.from(audio as string, "base64")) : wavOutput(audio)],
          };
        },
      );
    },
    async poll(job) {
      if (job?.provider !== provider || (job.model !== model && job.model !== music.id)) throw new ProviderError("invalid-input");
      throw new ProviderError("unavailable");
    },
    async cancel(job) {
      if (job?.provider !== provider || (job.model !== model && job.model !== music.id)) throw new ProviderError("invalid-input");
      return "unavailable";
    },
  };
}
