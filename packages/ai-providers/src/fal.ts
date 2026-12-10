/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { providerCatalog } from "./catalog.js";
import { ProviderError } from "./errors.js";
import { readBytes, readJson, requireSuccess, type HttpRequest } from "./http.js";
import { imageOutput, MAX_MEDIA_BYTES } from "./media.js";
import type { ProviderAdapter, ProviderJobRef } from "./types.js";
import { boundedText, generationInput, object, option, providerKey } from "./validation.js";

const provider = "fal";
const { id: model, input: fields } = providerCatalog.fal.model;
const queue = "https://queue.fal.run";
const queueRoots = ["fal-ai/flux-2", model];
const mediaHosts = new Set(["fal.media", "v3.fal.media", "v3b.fal.media"]);
const validId = (id: unknown): id is string =>
  typeof id === "string" && id.length >= 1 && id.length <= 200 && !/[^A-Za-z0-9_-]/.test(id);

function queueUrl(
  value: unknown,
  id: string,
  suffix: "" | "/status" | "/cancel",
  code: "invalid-input" | "invalid-response",
): string {
  if (
    typeof value !== "string" ||
    !queueRoots.some((root) => value === `${queue}/${root}/requests/${id}${suffix}`)
  ) {
    throw new ProviderError(code);
  }
  return value;
}

function mediaUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 4096) throw new ProviderError("invalid-response");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ProviderError("invalid-response");
  }
  if (
    url.protocol !== "https:" ||
    !mediaHosts.has(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.hash
  ) {
    throw new ProviderError("invalid-response");
  }
  return url.href;
}

function imageCount(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < fields.numImages.min ||
    value > fields.numImages.max
  ) {
    throw new ProviderError("invalid-input");
  }
  return value;
}

function falJob(job: ProviderJobRef): Extract<ProviderJobRef, { provider: "fal" }> {
  if (job?.provider !== provider || job.model !== model || !validId(job.id) || !job.queue)
    throw new ProviderError("invalid-input");
  const { id } = job;
  return {
    provider,
    model,
    id,
    queue: {
      statusUrl: queueUrl(job.queue.statusUrl, id, "/status", "invalid-input"),
      responseUrl: queueUrl(job.queue.responseUrl, id, "", "invalid-input"),
      cancelUrl: queueUrl(job.queue.cancelUrl, id, "/cancel", "invalid-input"),
      numImages: imageCount(job.queue.numImages),
      outputFormat: option(job.queue.outputFormat, fields.outputFormat),
    },
  };
}

export function falAdapter(request: HttpRequest): ProviderAdapter {
  return {
    async validateCredential(options) {
      providerKey(provider, options);
      return "unavailable";
    },
    async submit(raw, options) {
      const headers = {
        authorization: `Key ${providerKey(provider, options)}`,
        "content-type": "application/json",
      };
      const input = generationInput(raw, model, fields);
      const prompt = boundedText(input.prompt, fields.prompt.maxLength);
      const imageSize = option(input.imageSize, fields.imageSize);
      const outputFormat = option(input.outputFormat, fields.outputFormat);
      const numImages = imageCount(
        input.numImages === undefined ? fields.numImages.default : input.numImages,
      );
      const body = JSON.stringify({
        prompt,
        image_size: imageSize,
        num_images: numImages,
        output_format: outputFormat,
      });
      const value = await request(
        `${queue}/${model}`,
        { method: "POST", headers, body, signal: options.signal },
        async (response, signal) => {
          requireSuccess(response);
          return object(await readJson(response, signal));
        },
      );
      const id = value?.request_id;
      if (!validId(id) || !value) throw new ProviderError("invalid-response");
      return {
        provider,
        model,
        id,
        status: "queued",
        queue: {
          statusUrl: queueUrl(value.status_url, id, "/status", "invalid-response"),
          responseUrl: queueUrl(value.response_url, id, "", "invalid-response"),
          cancelUrl: queueUrl(value.cancel_url, id, "/cancel", "invalid-response"),
          numImages,
          outputFormat,
        },
      };
    },
    async poll(job, options) {
      const ref = falJob(job);
      const headers = { authorization: `Key ${providerKey(provider, options)}` };
      const init = { method: "GET", headers, signal: options.signal };
      const status = await request(ref.queue.statusUrl, init, async (response, signal) => {
        requireSuccess(response);
        return object(await readJson(response, signal));
      });
      if (status?.request_id !== undefined && status.request_id !== ref.id)
        throw new ProviderError("invalid-response");
      switch (status?.status) {
        case "IN_QUEUE":
          return { ...ref, status: "queued" };
        case "IN_PROGRESS":
          return { ...ref, status: "running" };
        case "COMPLETED":
          break;
        default:
          throw new ProviderError("invalid-response");
      }
      const images = await request(ref.queue.responseUrl, init, async (response, signal) => {
        requireSuccess(response);
        return object(await readJson(response, signal))?.images;
      });
      if (!Array.isArray(images) || images.length !== ref.queue.numImages)
        throw new ProviderError("invalid-response");
      const { outputFormat } = ref.queue;
      const urls = images.map((raw) => {
        const image = object(raw);
        if (image?.content_type !== undefined && image.content_type !== `image/${outputFormat}`) {
          throw new ProviderError("invalid-response");
        }
        return mediaUrl(image?.url);
      });
      const outputs = [];
      let remaining = MAX_MEDIA_BYTES;
      for (const url of urls) {
        const bytes = await request(
          url,
          { method: "GET", headers: {}, signal: options.signal },
          async (response, signal) => {
            if (!response.ok) throw new ProviderError("request-failed", response.status);
            return readBytes(response, signal, remaining);
          },
        );
        remaining -= bytes.byteLength;
        outputs.push(imageOutput(bytes, outputFormat));
      }
      return { ...ref, status: "completed", outputs };
    },
    async cancel(job, options) {
      const ref = falJob(job);
      const headers = { authorization: `Key ${providerKey(provider, options)}` };
      return request(
        ref.queue.cancelUrl,
        { method: "PUT", headers, signal: options.signal },
        async (response) => {
          switch (response.status) {
            case 200:
              return "cancelled";
            case 202:
              return "cancellation-requested";
            case 400:
              return "already-completed";
          }
          requireSuccess(response);
          throw new ProviderError("invalid-response");
        },
      );
    },
  };
}
