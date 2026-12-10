/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";
import { createProviderRegistry, type FetchLike } from "@diffusionstudio/ai-providers";
import { providerCatalog } from "@diffusionstudio/ai-providers/catalog";

const googleModel = providerCatalog.google.model.id;
const falModel = providerCatalog.fal.model.id;
const elevenModel = providerCatalog.elevenlabs.model.id;
const eleven = { credential: { provider: "elevenlabs", key: "fake-eleven-key" } } as const;
const mp3 = Uint8Array.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90, 0x64]);
const google = { credential: { provider: "google", key: "fake-google-key" } } as const;
const fal = { credential: { provider: "fal", key: "fake-fal-key" } } as const;
const queue = "https://queue.fal.run/fal-ai/flux-2/requests/example-id";
const media = "https://v3b.fal.media/files/example/image.png";
const urls = {
  request_id: "example-id",
  status_url: `${queue}/status`,
  response_url: queue,
  cancel_url: `${queue}/cancel`,
};
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/hWQAAAAASUVORK5CYII=",
  "base64",
);
const wav = Buffer.from(
  "524946462600000057415645666d74201000000001000100c05d000080bb00000200100064617461020000000000",
  "hex",
);

function setup() {
  const fetcher = vi.fn<FetchLike>();
  const providers = createProviderRegistry({ fetch: fetcher, timeoutMs: 50 });
  return {
    fetcher,
    googleAdapter: providers.get("google")!,
    falAdapter: providers.get("fal")!,
    elevenAdapter: providers.get("elevenlabs")!,
  };
}

function audio(data: string) {
  return { type: "model_output", content: [{ type: "audio", data }] };
}

function expectCall(
  fetcher: ReturnType<typeof setup>["fetcher"],
  call: number,
  url: string,
  init: Partial<RequestInit>,
) {
  expect(fetcher).toHaveBeenNthCalledWith(call, url, expect.objectContaining({ redirect: "error", ...init }));
}

describe("Google Gemini TTS", () => {
  it("validates through model details, requests unary WAV and uses the last output audio", async () => {
    const { fetcher, googleAdapter } = setup();
    fetcher.mockResolvedValueOnce(Response.json({ name: `models/${googleModel}` }));
    await expect(googleAdapter.validateCredential(google)).resolves.toBe("valid");
    expectCall(fetcher, 1, `https://generativelanguage.googleapis.com/v1beta/models/${googleModel}`, {
      method: "GET",
      headers: { "x-goog-api-key": google.credential.key },
    });
    fetcher.mockResolvedValueOnce(
      Response.json({ steps: [audio("ignored"), audio(wav.toString("base64"))] }),
    );
    const job = await googleAdapter.submit({ model: googleModel, prompt: "Hello", style: "Happy" }, google);
    expect(job).toMatchObject({
      status: "completed",
      provider: "google",
      model: googleModel,
      outputs: [{ mediaType: "audio/wav", bytes: Uint8Array.from(wav) }],
    });
    expect(job.id).toMatch(/^google:/);
    expectCall(fetcher, 2, "https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": google.credential.key },
    });
    expect(JSON.parse(fetcher.mock.calls[1][1].body as string)).toEqual({
      model: googleModel,
      input: [
        {
          type: "user_input",
          content: [
            { type: "text", text: "Hello", annotations: [{ type: "speech_metadata", style: "Happy" }] },
          ],
        },
      ],
      response_format: { type: "audio" },
      generation_config: { speech_config: [{ voice: "Kore" }] },
    });
    await expect(googleAdapter.cancel(job, google)).resolves.toBe("unavailable");
    await expect(googleAdapter.poll(job, google)).rejects.toMatchObject({ code: "unavailable" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    "",
    "!not-base64",
    Buffer.from("RIFF01234567890123456789012345678901234567890123").toString("base64"),
  ])("rejects invalid WAV data", async (data) => {
    const { fetcher, googleAdapter } = setup();
    fetcher.mockResolvedValueOnce(Response.json({ steps: [audio(data)] }));
    await expect(googleAdapter.submit({ model: googleModel, prompt: "Hello" }, google)).rejects.toMatchObject(
      { code: "invalid-response" },
    );
  });

  it("identifies an invalid Google key without exposing the response", async () => {
    const { fetcher, googleAdapter } = setup();
    fetcher.mockResolvedValueOnce(
      Response.json(
        { error: { details: [{ reason: "API_KEY_INVALID", message: google.credential.key }] } },
        { status: 400 },
      ),
    );
    await expect(googleAdapter.validateCredential(google)).resolves.toBe("invalid");
  });
});

describe("fal FLUX.2 Klein", () => {
  it("submits once, maintains stable identity across polls and downloads all outputs without credentials", async () => {
    const { fetcher, falAdapter } = setup();
    await expect(falAdapter.validateCredential(fal)).resolves.toBe("unavailable");
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(Response.json(urls));
    const request = {
      model: falModel,
      prompt: "A tree",
      numImages: 2,
      outputFormat: "png",
      imageSize: "square_hd",
    };
    const job = await falAdapter.submit(request, fal);
    const headers = { authorization: `Key ${fal.credential.key}` };
    expect(job).toMatchObject({ status: "queued", provider: "fal", model: falModel, id: "example-id" });
    expectCall(fetcher, 1, `https://queue.fal.run/${falModel}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
    });
    expect(JSON.parse(fetcher.mock.calls[0][1].body as string)).toEqual({
      prompt: "A tree",
      num_images: 2,
      output_format: "png",
      image_size: "square_hd",
    });
    fetcher.mockResolvedValueOnce(Response.json({ status: "IN_QUEUE" }));
    await expect(falAdapter.poll(job, fal)).resolves.toEqual(job);
    fetcher.mockResolvedValueOnce(Response.json({ status: "IN_PROGRESS" }));
    await expect(falAdapter.poll(job, fal)).resolves.toEqual({ ...job, status: "running" });
    expectCall(fetcher, 3, `${queue}/status`, { method: "GET", headers });
    fetcher.mockResolvedValueOnce(Response.json({ status: "COMPLETED" }));
    fetcher.mockResolvedValueOnce(
      Response.json({
        images: [
          { url: media, content_type: "image/png" },
          { url: media, content_type: "image/png" },
        ],
      }),
    );
    fetcher.mockImplementationOnce(async () => new Response(Uint8Array.from(png)));
    fetcher.mockImplementationOnce(async () => new Response(Uint8Array.from(png)));
    await expect(falAdapter.poll(job, fal)).resolves.toEqual({
      ...job,
      status: "completed",
      outputs: Array(2).fill({ mediaType: "image/png", bytes: Uint8Array.from(png) }),
    });
    expectCall(fetcher, 5, queue, { method: "GET", headers });
    expectCall(fetcher, 6, media, { method: "GET", headers: {} });
    expectCall(fetcher, 7, media, { method: "GET", headers: {} });
  });

  it.each([
    [200, "cancelled"],
    [202, "cancellation-requested"],
    [400, "already-completed"],
  ])("normalizes cancellation HTTP %s", async (status, expected) => {
    const { fetcher, falAdapter } = setup();
    fetcher.mockResolvedValueOnce(Response.json(urls)).mockResolvedValueOnce(new Response(null, { status }));
    const job = await falAdapter.submit({ model: falModel, prompt: "A tree" }, fal);
    await expect(falAdapter.cancel(job, fal)).resolves.toBe(expected);
    expectCall(fetcher, 2, `${queue}/cancel`, {
      method: "PUT",
      headers: { authorization: `Key ${fal.credential.key}` },
    });
  });

  it("accepts full model queue paths and revalidates the handle before authenticated calls", async () => {
    const { fetcher, falAdapter } = setup();
    const fullPath = `https://queue.fal.run/${falModel}/requests/example-id`;
    fetcher.mockResolvedValueOnce(
      Response.json({
        request_id: "example-id",
        status_url: `${fullPath}/status`,
        response_url: fullPath,
        cancel_url: `${fullPath}/cancel`,
      }),
    );
    const job = await falAdapter.submit({ model: falModel, prompt: "A tree" }, fal);
    if (job.provider !== "fal") throw new Error("Expected a fal job");
    await expect(falAdapter.poll(job, google)).rejects.toMatchObject({ code: "missing-credential" });
    const otherId = { ...job, id: "another-job" };
    await expect(falAdapter.cancel(otherId, fal)).rejects.toMatchObject({ code: "invalid-input" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValueOnce(Response.json({ status: "IN_QUEUE", request_id: "another-job" }));
    await expect(falAdapter.poll(job, fal)).rejects.toMatchObject({ code: "invalid-response" });
    expectCall(fetcher, 2, `${fullPath}/status`, { method: "GET" });
  });

  it.each([
    { status_url: "https://queue.fal.run.evil.test/fal-ai/flux-2/requests/example-id/status" },
    { status_url: `${queue}/cancel` },
    { cancel_url: queue },
    { response_url: `${queue}?key=evil` },
    { request_id: "other-id" },
    { request_id: "../escape" },
  ])("rejects queue URL or identity mismatches after a single POST", async (patch) => {
    const { fetcher, falAdapter } = setup();
    fetcher.mockResolvedValueOnce(Response.json({ ...urls, ...patch }));
    await expect(falAdapter.submit({ model: falModel, prompt: "A tree" }, fal)).rejects.toMatchObject({
      code: "invalid-response",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    "https://fal.media@evil.test/image.png",
    "https://fal.media.evil.test/image.png",
    "https://undocumented.fal.media/image.png",
    "https://v3b.fal.media:8443/image.png",
    "http://fal.media/image.png",
  ])("rejects unsafe media URLs before download", async (url) => {
    const { fetcher, falAdapter } = setup();
    fetcher
      .mockResolvedValueOnce(Response.json(urls))
      .mockResolvedValueOnce(Response.json({ status: "COMPLETED" }));
    fetcher.mockResolvedValueOnce(Response.json({ images: [{ url }] }));
    const job = await falAdapter.submit({ model: falModel, prompt: "A tree" }, fal);
    await expect(falAdapter.poll(job, fal)).rejects.toMatchObject({ code: "invalid-response" });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it.each(["", "fake PNG"])("rejects malformed or empty image data", async (body) => {
    const { fetcher, falAdapter } = setup();
    fetcher
      .mockResolvedValueOnce(Response.json(urls))
      .mockResolvedValueOnce(Response.json({ status: "COMPLETED" }));
    fetcher
      .mockResolvedValueOnce(Response.json({ images: [{ url: media }] }))
      .mockResolvedValueOnce(new Response(body));
    const job = await falAdapter.submit({ model: falModel, prompt: "A tree", outputFormat: "png" }, fal);
    await expect(falAdapter.poll(job, fal)).rejects.toMatchObject({ code: "invalid-response" });
  });
});

describe("ElevenLabs TTS", () => {
  const tts = (voiceId: string) =>
    `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`;

  it("validates a key through the model list and reports an invalid one", async () => {
    const { fetcher, elevenAdapter } = setup();
    fetcher.mockResolvedValueOnce(Response.json([{ model_id: "eleven_v3" }, { model_id: elevenModel }]));
    await expect(elevenAdapter.validateCredential(eleven)).resolves.toBe("valid");
    expectCall(fetcher, 1, "https://api.elevenlabs.io/v1/models", {
      method: "GET",
      headers: { "xi-api-key": eleven.credential.key },
    });
    fetcher.mockResolvedValueOnce(Response.json({ detail: { status: "invalid_api_key" } }, { status: 401 }));
    await expect(elevenAdapter.validateCredential(eleven)).resolves.toBe("invalid");
  });

  it("requests MP3 speech for the mapped voice and returns the bytes", async () => {
    const { fetcher, elevenAdapter } = setup();
    fetcher.mockResolvedValueOnce(new Response(mp3));
    const job = await elevenAdapter.submit({ model: elevenModel, prompt: "Hello", voice: "Sarah" }, eleven);
    expect(job).toMatchObject({
      status: "completed",
      provider: "elevenlabs",
      model: elevenModel,
      outputs: [{ mediaType: "audio/mpeg", bytes: mp3 }],
    });
    expect(job.id).toMatch(/^elevenlabs:/);
    expectCall(fetcher, 1, tts("EXAVITQu4vr4xnSDxMaL"), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "audio/mpeg", "xi-api-key": eleven.credential.key },
    });
    expect(JSON.parse(fetcher.mock.calls[0][1].body as string)).toEqual({ text: "Hello", model_id: elevenModel });

    fetcher.mockResolvedValueOnce(new Response(Uint8Array.from([0xff, 0xf3, 0x44, 0xc4])));
    await elevenAdapter.submit({ model: elevenModel, prompt: "Hi" }, eleven);
    expectCall(fetcher, 2, tts("JBFqnCBsd6RMkjVDRZzb"), { method: "POST" });
    await expect(elevenAdapter.cancel(job, eleven)).resolves.toBe("unavailable");
    await expect(elevenAdapter.poll(job, eleven)).rejects.toMatchObject({ code: "unavailable" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([[Buffer.from("RIFF0000WAVE")], [Response.json({ audio: "x" })]])(
    "rejects a response that is not MP3",
    async (body) => {
      const { fetcher, elevenAdapter } = setup();
      fetcher.mockResolvedValueOnce(body instanceof Response ? body : new Response(body));
      await expect(elevenAdapter.submit({ model: elevenModel, prompt: "Hello" }, eleven)).rejects.toMatchObject({
        code: "invalid-response",
      });
    },
  );

  it("maps a rejected key to invalid-credential", async () => {
    const { fetcher, elevenAdapter } = setup();
    fetcher.mockResolvedValueOnce(new Response(eleven.credential.key, { status: 401 }));
    await expect(elevenAdapter.submit({ model: elevenModel, prompt: "Hello" }, eleven)).rejects.toMatchObject({
      code: "invalid-credential",
      status: 401,
    });
  });

  it("rejects unknown voices, extra fields and a missing key without sending requests", async () => {
    const { fetcher, elevenAdapter } = setup();
    const request = { model: elevenModel, prompt: "Hello" };
    for (const patch of [{ voice: "Kore" }, { voice: "JBFqnCBsd6RMkjVDRZzb" }, { style: "Happy" }, { prompt: "x".repeat(10_001) }]) {
      await expect(elevenAdapter.submit({ ...request, ...patch }, eleven)).rejects.toMatchObject({
        code: "invalid-input",
      });
    }
    for (const options of [{}, google]) {
      await expect(elevenAdapter.submit(request, options)).rejects.toMatchObject({ code: "missing-credential" });
      await expect(elevenAdapter.validateCredential(options)).rejects.toMatchObject({ code: "missing-credential" });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("provider boundaries", () => {
  it("rejects missing, malformed and cross-provider keys, unowned models, unknown fields and out-of-bounds values without sending requests", async () => {
    const { fetcher, falAdapter, googleAdapter } = setup();
    const request = { model: falModel, prompt: "A tree" };
    for (const options of [{}, google, { credential: { provider: "fal" as const, key: "fake\nkey" } }]) {
      await expect(falAdapter.submit(request, options)).rejects.toMatchObject({ code: "missing-credential" });
    }
    for (const patch of [
      { model: googleModel },
      { voice: "Kore" },
      { inputImage: "url" },
      { numImages: 5 },
      { imageSize: {} },
      { outputFormat: "gif" },
      { prompt: " " },
    ]) {
      await expect(falAdapter.submit({ ...request, ...patch }, fal)).rejects.toMatchObject({
        code: "invalid-input",
      });
    }
    await expect(
      googleAdapter.submit({ model: googleModel, prompt: "Hello", style: 1 }, google),
    ).rejects.toMatchObject({ code: "invalid-input" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("redacts errors, normalizes rate limits, rejects redirects and does not retry a paid POST", async () => {
    const { fetcher, falAdapter } = setup();
    const request = { model: falModel, prompt: "A tree" };
    fetcher.mockResolvedValueOnce(new Response(fal.credential.key, { status: 429 }));
    await expect(falAdapter.submit(request, fal)).rejects.toMatchObject({
      code: "rate-limited",
      status: 429,
      message: "The provider rate limit was reached.",
    });
    fetcher.mockResolvedValueOnce(Response.redirect("https://outside.test"));
    await expect(falAdapter.submit(request, fal)).rejects.toMatchObject({
      code: "request-failed",
      status: 302,
    });
    fetcher.mockRejectedValueOnce(new Error(fal.credential.key));
    await expect(falAdapter.submit(request, fal)).rejects.toMatchObject({
      code: "request-failed",
      message: "The provider request failed.",
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("bounds stalled fetches, stalled bodies and oversized responses", async () => {
    const { fetcher, googleAdapter } = setup();
    const request = { model: googleModel, prompt: "Hello" };
    fetcher.mockImplementationOnce(() => new Promise(() => {}));
    await expect(googleAdapter.submit(request, google)).rejects.toMatchObject({ code: "timeout" });
    fetcher.mockResolvedValueOnce(new Response(new ReadableStream({ pull() {} })));
    await expect(googleAdapter.submit(request, google)).rejects.toMatchObject({ code: "timeout" });
    fetcher.mockResolvedValueOnce(new Response(new Uint8Array(1024 * 1024 + 1)));
    await expect(googleAdapter.validateCredential(google)).rejects.toMatchObject({
      code: "response-too-large",
    });
    const controller = new AbortController();
    controller.abort("secret reason");
    await expect(
      googleAdapter.submit(request, { ...google, signal: controller.signal }),
    ).rejects.toMatchObject({ code: "aborted", message: "The provider request was aborted." });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
