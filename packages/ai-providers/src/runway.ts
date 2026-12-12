/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { providerCatalog } from "./catalog.js";
import { ProviderError } from "./errors.js";
import { readBytes, readJson, requireSuccess, type HttpRequest } from "./http.js";
import { MAX_MEDIA_BYTES, mp4Output } from "./media.js";
import type { ProviderAdapter, ProviderJobRef, ProviderRequestOptions } from "./types.js";
import { boundedText, flag, generationInput, inputImages, object, option, providerKey } from "./validation.js";

const provider = "runway";
const [{ id: model, input: spec }] = providerCatalog.runway.models;
const api = "https://api.dev.runwayml.com/v1";
const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const headers = (options: ProviderRequestOptions) => ({
  authorization: `Bearer ${providerKey(provider, options)}`,
  "X-Runway-Version": "2024-11-06",
});
const taskUrl = (job: ProviderJobRef) => {
  if (job.provider !== provider || job.model !== model || !validId(job.id)) throw new ProviderError("invalid-input");
  return `${api}/tasks/${job.id}`;
};
const taskJson = async (response: Response, signal: AbortSignal) => {
  requireSuccess(response);
  return object(await readJson(response, signal));
};

export function runwayAdapter(request: HttpRequest): ProviderAdapter {
  return {
    async validateCredential(options) {
      providerKey(provider, options);
      return "unavailable";
    },
    async submit(raw, options) {
      const input = generationInput(raw, model, spec);
      const duration = spec.duration.values.find((value) => value === (input.duration ?? spec.duration.default));
      if (duration === undefined) throw new ProviderError("invalid-input");
      const portrait = option(input.aspectRatio, spec.aspectRatio) === "9:16";
      const hd = option(input.resolution, spec.resolution) === "1080p";
      if (hd && duration !== 8) throw new ProviderError("invalid-input");
      const ratio = hd ? (portrait ? "1080:1920" : "1920:1080") : (portrait ? "720:1280" : "1280:720");
      const promptImage = input.images === undefined ? undefined : inputImages(input.images, spec.images).map(
        ({ bytes, mediaType }, index) => ({
          uri: `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`,
          position: index === 0 ? "first" : "last",
        }),
      );
      const task = await request(`${api}/${promptImage ? "image_to_video" : "text_to_video"}`, {
        method: "POST",
        headers: { ...headers(options), "content-type": "application/json" },
        signal: options.signal,
        body: JSON.stringify({ model, promptText: boundedText(input.prompt, spec.prompt.maxLength), ratio, duration, audio: flag(input.generateAudio), promptImage }),
      }, taskJson);
      if (!validId(task?.id)) throw new ProviderError("invalid-response");
      return { provider, model, id: task.id, status: "queued" };
    },
    async poll(job, options) {
      const result = await request(taskUrl(job), { headers: headers(options), signal: options.signal }, taskJson);
      const ref = { provider, model, id: job.id } as const;
      if (result?.id !== job.id) throw new ProviderError("invalid-response");
      switch (result.status) {
        case "PENDING":
        case "THROTTLED": return { ...ref, status: "queued" };
        case "RUNNING": return { ...ref, status: "running" };
        case "FAILED":
        case "CANCELLED": throw new ProviderError("request-failed");
        case "SUCCEEDED": break;
        default: throw new ProviderError("invalid-response");
      }
      const location = Array.isArray(result.output) && result.output.length === 1 ? result.output[0] : undefined;
      if (typeof location !== "string" || location.length > 4096) throw new ProviderError("invalid-response");
      const url = URL.parse(location);
      if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
          url.hostname !== "dnznrvs05pmza.cloudfront.net") throw new ProviderError("invalid-response");
      const output = await request(url.href, { signal: options.signal }, async (response, signal) => {
        requireSuccess(response);
        return mp4Output(await readBytes(response, signal, MAX_MEDIA_BYTES));
      });
      return { ...ref, status: "completed", outputs: [output] };
    },
    async cancel(job, options) {
      return request(taskUrl(job), { method: "DELETE", headers: headers(options), signal: options.signal }, async (response) => {
        if (response.status === 404) return "already-completed";
        requireSuccess(response);
        return "cancelled";
      });
    },
  };
}
