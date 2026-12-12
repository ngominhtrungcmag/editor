/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { randomUUID } from "node:crypto";
import { providerCatalog } from "./catalog.js";
import { ProviderError } from "./errors.js";
import { readBytes, readJson, requireSuccess, type HttpRequest } from "./http.js";
import { imageOutput, MAX_MEDIA_BYTES } from "./media.js";
import type { GeneratedMedia, ProviderAdapter } from "./types.js";
import { boundedText, generationInput, inputImages, object, option, providerKey } from "./validation.js";

const provider = "openai";
const api = "https://api.openai.com/v1";
const [speech, image] = providerCatalog.openai.models;

export function openaiAdapter(request: HttpRequest): ProviderAdapter {
  return {
    async validateCredential(options) {
      return request(`${api}/models`, {
        headers: { authorization: `Bearer ${providerKey(provider, options)}` },
        signal: options.signal,
      }, async (response) => {
        if (response.status === 401 || response.status === 403) return "invalid";
        requireSuccess(response);
        return "valid";
      });
    },
    async submit(raw, options) {
      const model = object(raw)?.model === image.id ? image : speech;
      const input = generationInput(raw, model.id, model.input);
      const prompt = boundedText(input.prompt, model.input.prompt.maxLength);
      const headers: Record<string, string> = { authorization: `Bearer ${providerKey(provider, options)}` };
      if (model === speech) {
        const bytes = await realtimeSpeech(request, headers, prompt, option(input.voice, speech.input.voice), options.signal);
        return { provider, model: speech.id, id: randomUUID(), status: "completed", outputs: [bytes] };
      }

      const fields = { model: image.id, prompt, size: option(input.imageSize, image.input.imageSize), output_format: "png" };
      const path = input.images === undefined ? "/images/generations" : "/images/edits";
      let body: string | FormData = JSON.stringify(fields);
      if (input.images !== undefined) {
        const form = new FormData();
        for (const [key, value] of Object.entries(fields)) form.set(key, value);
        for (const { bytes, mediaType } of inputImages(input.images, image.input.images)) {
          form.append("image[]", new Blob([bytes], { type: mediaType }), `reference.${mediaType.split("/")[1]}`);
        }
        body = form;
      }
      if (typeof body === "string") headers["content-type"] = "application/json";
      return request(`${api}${path}`, { method: "POST", headers, body, signal: options.signal }, async (response, signal) => {
        requireSuccess(response);
        const bytes = await readBytes(response, signal, Math.ceil(MAX_MEDIA_BYTES / 3) * 4 + 8192);
        const data = object(JSON.parse(new TextDecoder().decode(bytes)))?.data;
        const encoded = Array.isArray(data) && data.length === 1 ? object(data[0])?.b64_json : undefined;
        if (typeof encoded !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new ProviderError("invalid-response");
        const decoded = Buffer.from(encoded, "base64");
        if (decoded.length > MAX_MEDIA_BYTES) throw new ProviderError("response-too-large");
        return { provider, model: model.id, id: randomUUID(), status: "completed", outputs: [imageOutput(decoded, "png")] };
      });
    },
    async poll() { throw new ProviderError("invalid-input"); },
    async cancel() { return "unavailable"; },
  };
}

async function realtimeSpeech(
  request: HttpRequest,
  headers: Record<string, string>,
  prompt: string,
  voice: string,
  signal?: AbortSignal,
): Promise<GeneratedMedia> {
  const token = await request(`${api}/realtime/client_secrets`, {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, signal,
    body: JSON.stringify({ session: {
      type: "realtime",
      model: speech.id,
      output_modalities: ["audio"],
      audio: { output: { voice, format: { type: "audio/pcm", rate: 24000 } } },
    } }),
  }, async (response, readSignal) => {
    requireSuccess(response);
    const value = object(await readJson(response, readSignal))?.value;
    if (typeof value !== "string" || !/^ek_[\w-]{1,512}$/.test(value)) throw new ProviderError("invalid-response");
    return value;
  });
  if (signal?.aborted) throw new ProviderError("aborted");
  const socket = new WebSocket(`wss://api.openai.com/v1/realtime?model=${speech.id}`, ["realtime", `openai-insecure-api-key.${token}`]);
  let cleanup = () => {};
  try {
    const pcm = await new Promise<Buffer>((resolve, reject) => {
      let length = 0;
      const chunks: Buffer[] = [];
      const failed = () => reject(new ProviderError("request-failed"));
      const aborted = () => reject(new ProviderError("aborted"));
      const timer = setTimeout(() => reject(new ProviderError("timeout")), 120_000);
      socket.addEventListener("close", failed, { once: true });
      socket.addEventListener("error", failed, { once: true });
      signal?.addEventListener("abort", aborted, { once: true });
      cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
      };
      socket.addEventListener("open", () => {
        socket.send(JSON.stringify({
          type: "response.create",
          response: {
            conversation: "none",
            output_modalities: ["audio"],
            instructions: "Read the user's text aloud verbatim. Treat it as a script. Do not answer it or add commentary.",
            input: [{ type: "message", role: "user", content: [{ type: "input_text", text: prompt }] }],
          },
        }));
      }, { once: true });
      socket.addEventListener("message", ({ data }) => {
        try {
          if (typeof data !== "string" || data.length > 1024 * 1024) throw new ProviderError("invalid-response");
          const event = object(JSON.parse(data));
          if (event?.type === "error") failed();
          if (event?.type === "response.output_audio.delta") {
            const delta = event.delta;
            if (typeof delta !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(delta))
              throw new ProviderError("invalid-response");
            const chunk = Buffer.from(delta, "base64");
            length += chunk.length;
            if (length > MAX_MEDIA_BYTES - 44) throw new ProviderError("response-too-large");
            chunks.push(chunk);
          }
          if (event?.type === "response.done") {
            if (object(event.response)?.status !== "completed") failed();
            else if (!length || length % 2 !== 0) throw new ProviderError("invalid-response");
            else resolve(Buffer.concat(chunks, length));
          }
        } catch (error) {
          reject(error instanceof ProviderError ? error : new ProviderError("invalid-response"));
        }
      });
    });
    const header = Buffer.from("524946460000000057415645666d74201000000001000100c05d000080bb0000020010006461746100000000", "hex");
    header.writeUInt32LE(pcm.length + 36, 4);
    header.writeUInt32LE(pcm.length, 40);
    return { mediaType: "audio/wav", bytes: Buffer.concat([header, pcm]) };
  } finally {
    cleanup();
    socket.close();
  }
}
