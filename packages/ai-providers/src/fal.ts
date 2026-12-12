/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { providerCatalog } from "./catalog.js";
import { ProviderError } from "./errors.js";
import { readBytes, readJson, requireSuccess, type HttpRequest } from "./http.js";
import { imageOutput, MAX_MEDIA_BYTES, mp4Output } from "./media.js";
import type { ProviderAdapter, ProviderJobRef } from "./types.js";
import { boundedText, generationInput, inputImages, object, option, flag, providerKey } from "./validation.js";

const provider = "fal";
const [textToImage, edit, video] = providerCatalog.fal.models;
const fields = textToImage.input; // numImages and outputFormat limits are shared by both models
const queue = "https://queue.fal.run";
const videoEndpoints = [video.id, `${video.id}/image-to-video`, `${video.id}/first-last-frame-to-video`] as const;
const queueRoots = (model: string) => model === video.id
  ? ["fal-ai/veo3.1", ...videoEndpoints]
  : ["fal-ai/flux-2", model];
const mediaHosts = new Set(["fal.media", "v3.fal.media", "v3b.fal.media"]);
const validId = (id: unknown): id is string =>
  typeof id === "string" && id.length >= 1 && id.length <= 200 && !/[^A-Za-z0-9_-]/.test(id);

function queueUrl(
  value: unknown,
  id: string,
  suffix: "" | "/status" | "/cancel",
  code: "invalid-input" | "invalid-response",
  model: string,
): string {
  if (
    typeof value !== "string" ||
    !queueRoots(model).some((root) => value === `${queue}/${root}/requests/${id}${suffix}`)
  ) {
    throw new ProviderError(code);
  }
  return value;
}

function mediaUrl(value: unknown, video: boolean): string {
  if (typeof value !== "string" || value.length > 4096) throw new ProviderError("invalid-response");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ProviderError("invalid-response");
  }
  if (
    url.protocol !== "https:" ||
    !(mediaHosts.has(url.hostname) ||
      (video && url.hostname === "storage.googleapis.com" && url.pathname.startsWith("/falserverless/"))) ||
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

export function validateFalJob(job: ProviderJobRef): Extract<ProviderJobRef, { provider: "fal" }> {
  if (job?.provider !== provider || ![textToImage.id, edit.id, video.id].some((id) => id === job.model) || !validId(job.id) || !job.queue)
    throw new ProviderError("invalid-input");
  const { id, model } = job;
  if (model === video.id && job.queue.numImages !== 1) throw new ProviderError("invalid-input");
  return {
    provider,
    model,
    id,
    queue: {
      statusUrl: queueUrl(job.queue.statusUrl, id, "/status", "invalid-input", model),
      responseUrl: queueUrl(job.queue.responseUrl, id, "", "invalid-input", model),
      cancelUrl: queueUrl(job.queue.cancelUrl, id, "/cancel", "invalid-input", model),
      numImages: imageCount(job.queue.numImages),
      outputFormat: model === video.id
        ? option(job.queue.outputFormat, { default: "mp4", values: ["mp4"] })
        : option(job.queue.outputFormat, fields.outputFormat),
    },
  };
}

function videoInput(raw: unknown) {
  const spec = video.input;
  const input = generationInput(raw, video.id, spec);
  const duration = spec.duration.values.find((seconds) => seconds === (input.duration ?? spec.duration.default));
  if (duration === undefined) throw new ProviderError("invalid-input");
  const resolution = option(input.resolution, spec.resolution);
  if (resolution === "1080p" && duration !== 8) throw new ProviderError("invalid-input");
  const frames = input.images === undefined ? [] : inputImages(input.images, spec.images).map(dataUri);
  return {
    endpoint: videoEndpoints[frames.length]!,
    body: {
      prompt: boundedText(input.prompt, spec.prompt.maxLength),
      aspect_ratio: option(input.aspectRatio, spec.aspectRatio),
      resolution,
      duration: `${duration}s`,
      generate_audio: flag(input.generateAudio),
      auto_fix: false,
      ...(frames.length === 2 ? { first_frame_url: frames[0], last_frame_url: frames[1] } : { image_url: frames[0] }),
    },
  };
}

const dataUri = ({ bytes, mediaType }: { bytes: Uint8Array; mediaType: string }) =>
  `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;

function imageInput(raw: unknown) {
  const editing = object(raw)?.model === edit.id;
  const model = editing ? edit.id : textToImage.id;
  const spec = editing ? edit.input : textToImage.input;
  const input = generationInput(raw, model, spec);
  const numImages = imageCount(input.numImages === undefined ? fields.numImages.default : input.numImages);
  const outputFormat = option(input.outputFormat, spec.outputFormat);
  return {
    model, endpoint: model, numImages, outputFormat,
    body: {
      prompt: boundedText(input.prompt, spec.prompt.maxLength),
      image_size: editing && input.imageSize === undefined ? undefined : option(input.imageSize, fields.imageSize),
      num_images: numImages,
      output_format: outputFormat,
      image_urls: editing ? inputImages(input.images, edit.input.images).map(dataUri) : undefined,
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
      const { model, endpoint, numImages, outputFormat, body } = object(raw)?.model === video.id
        ? { ...videoInput(raw), model: video.id, numImages: 1, outputFormat: "mp4" as const }
        : imageInput(raw);
      const value = await request(
        `${queue}/${endpoint}`,
        { method: "POST", headers, body: JSON.stringify(body), signal: options.signal },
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
          statusUrl: queueUrl(value.status_url, id, "/status", "invalid-response", model),
          responseUrl: queueUrl(value.response_url, id, "", "invalid-response", model),
          cancelUrl: queueUrl(value.cancel_url, id, "/cancel", "invalid-response", model),
          numImages,
          outputFormat,
        },
      };
    },
    async poll(job, options) {
      const ref = validateFalJob(job);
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
      const { outputFormat } = ref.queue;
      const images = await request(ref.queue.responseUrl, init, async (response, signal) => {
        requireSuccess(response);
        const result = object(await readJson(response, signal));
        return outputFormat === "mp4" ? [result?.video] : result?.images;
      });
      if (!Array.isArray(images) || images.length !== ref.queue.numImages)
        throw new ProviderError("invalid-response");
      const urls = images.map((raw) => {
        const image = object(raw);
        if (image?.content_type !== undefined && image.content_type !== (outputFormat === "mp4" ? "video/mp4" : `image/${outputFormat}`)) {
          throw new ProviderError("invalid-response");
        }
        return mediaUrl(image?.url, outputFormat === "mp4");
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
        outputs.push(outputFormat === "mp4" ? mp4Output(bytes) : imageOutput(bytes, outputFormat));
      }
      return { ...ref, status: "completed", outputs };
    },
    async cancel(job, options) {
      const ref = validateFalJob(job);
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
