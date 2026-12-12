/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createProviderRegistry, type FetchLike } from "@diffusionstudio/ai-providers";
import { defaultModel, findModel, providerCatalog } from "@diffusionstudio/ai-providers/catalog";

const googleModel = providerCatalog.google.models[0].id;
const falModel = providerCatalog.fal.models[0].id;
const elevenModel = providerCatalog.elevenlabs.models[0].id;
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

function setup(timeoutMs = 50) {
  const fetcher = vi.fn<FetchLike>();
  const providers = createProviderRegistry({ fetch: fetcher, timeoutMs });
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

  it("retries fal polling and media downloads without replaying the submit", async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const { fetcher, falAdapter } = setup(5000);
    fetcher.mockResolvedValueOnce(Response.json(urls))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ status: "COMPLETED" }))
      .mockResolvedValueOnce(Response.json({ images: [{ url: media }] }))
      .mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValueOnce(new Response(png));
    const job = await falAdapter.submit({ model: falModel, prompt: "A tree", outputFormat: "png" }, fal);
    const poll = falAdapter.poll(job, fal);
    await vi.advanceTimersByTimeAsync(500);
    await expect(poll).resolves.toMatchObject({ status: "completed" });
    expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual(["POST", "GET", "GET", "GET", "GET", "GET"]);
    expectCall(fetcher, 6, media, { headers: {} });
  });

  it("honors Retry-After and stops after two credential retries", async () => {
    const { fetcher, googleAdapter } = setup(5000);
    fetcher.mockImplementation(async () => new Response(null, { status: 429, headers: { "Retry-After": "1" } }));
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const exhausted = expect(googleAdapter.validateCredential(google)).rejects.toMatchObject({ code: "rate-limited", status: 429 });
    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await exhausted;
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("never retries early when Retry-After exceeds the request budget", async () => {
    const { fetcher, googleAdapter } = setup(5000);
    fetcher.mockResolvedValueOnce(new Response(null, {
      status: 503, headers: { "Retry-After": new Date(Date.now() + 60_000).toUTCString() },
    }));
    await expect(googleAdapter.validateCredential(google)).rejects.toMatchObject({ status: 503 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("cancels credential backoff", async () => {
    const { fetcher, googleAdapter } = setup(5000);
    const controller = new AbortController();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const validation = googleAdapter.validateCredential({ ...google, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await expect(validation).rejects.toMatchObject({ code: "aborted" });
    expect(vi.getTimerCount()).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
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

describe("catalog lookup", () => {
  it("defaults to the first model and finds a model only on its own provider", () => {
    expect(defaultModel("elevenlabs").id).toBe("eleven_multilingual_v2");
    expect(findModel("elevenlabs", "music_v1")?.capability).toBe("text-to-music");
    expect(findModel("elevenlabs", "eleven_text_to_sound_v2")?.capability).toBe("text-to-sfx");
    expect(findModel("fal", "fal-ai/flux-2/klein/9b/edit")?.capability).toBe("image-edit");
    expect(findModel("apple", "apple-upscale")?.capability).toBe("image-upscale");
    expect(findModel("google", "music_v1")).toBeUndefined();
    expect(findModel("fal", undefined)).toBeUndefined();
  });
});

const mp3Response = () => new Response(mp3);
const eleven2 = { credential: { provider: "elevenlabs", key: "fake-eleven-key" } } as const;

describe("ElevenLabs music and sound effects", () => {
  it("composes music from a prompt and a length in seconds", async () => {
    const { fetcher, elevenAdapter } = setup();
    fetcher.mockResolvedValueOnce(mp3Response());
    const job = await elevenAdapter.submit({ model: "music_v1", prompt: "calm piano", duration: 12.5 }, eleven2);
    expect(job).toMatchObject({ status: "completed", model: "music_v1", outputs: [{ mediaType: "audio/mpeg" }] });
    expectCall(fetcher, 1, "https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128", {
      method: "POST",
      headers: expect.objectContaining({ "xi-api-key": "fake-eleven-key" }),
      body: JSON.stringify({ prompt: "calm piano", model_id: "music_v1", music_length_ms: 12500 }),
    });
  });

  it("generates a sound effect, with optional duration and loop", async () => {
    const { fetcher, elevenAdapter } = setup();
    fetcher.mockResolvedValueOnce(mp3Response());
    await elevenAdapter.submit({ model: "eleven_text_to_sound_v2", prompt: "door slam", duration: 2, loop: true }, eleven2);
    expectCall(fetcher, 1, "https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128", {
      body: JSON.stringify({ text: "door slam", model_id: "eleven_text_to_sound_v2", duration_seconds: 2, loop: true }),
    });
    fetcher.mockResolvedValueOnce(mp3Response());
    await elevenAdapter.submit({ model: "eleven_text_to_sound_v2", prompt: "rain" }, eleven2);
    expectCall(fetcher, 2, "https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128", {
      body: JSON.stringify({ text: "rain", model_id: "eleven_text_to_sound_v2" }),
    });
  });

  it("refuses out-of-range lengths, bad fields and a wrong-model field before any request", async () => {
    const { fetcher, elevenAdapter } = setup();
    for (const request of [
      { model: "music_v1", prompt: "x", duration: 2 },
      { model: "music_v1", prompt: "x", duration: 601 },
      { model: "music_v1", prompt: "x", loop: true },
      { model: "music_v1", prompt: " " },
      { model: "eleven_text_to_sound_v2", prompt: "x", duration: 0.4 },
      { model: "eleven_text_to_sound_v2", prompt: "x", duration: 31 },
      { model: "eleven_text_to_sound_v2", prompt: "x", loop: "yes" },
      { model: "eleven_text_to_sound_v2", prompt: "x", voice: "George" },
    ])
      await expect(elevenAdapter.submit(request, eleven2)).rejects.toMatchObject({ code: "invalid-input" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("maps provider errors and an invalid or oversized answer", async () => {
    const { fetcher, elevenAdapter } = setup();
    const request = { model: "music_v1", prompt: "x" };
    fetcher.mockResolvedValueOnce(new Response("fake-eleven-key", { status: 422 }));
    await expect(elevenAdapter.submit(request, eleven2)).rejects.toMatchObject({ code: "request-failed", status: 422 });
    fetcher.mockResolvedValueOnce(new Response(Uint8Array.from([1, 2, 3, 4])));
    await expect(elevenAdapter.submit(request, eleven2)).rejects.toMatchObject({ code: "invalid-response" });
    fetcher.mockResolvedValueOnce(new Response(new Uint8Array(24 * 1024 * 1024 + 1)));
    await expect(elevenAdapter.submit(request, eleven2)).rejects.toMatchObject({ code: "response-too-large" });
  });
});

const editModel = "fal-ai/flux-2/klein/9b/edit";
const image = { bytes: Uint8Array.from(png), mediaType: "image/png" };

describe("fal FLUX.2 Klein 9B Edit", () => {
  it("sends the images as data URIs, then polls and downloads like text to image", async () => {
    const { fetcher, falAdapter } = setup();
    fetcher.mockResolvedValueOnce(Response.json(urls));
    const job = await falAdapter.submit(
      { model: editModel, prompt: "Make it night", images: [image, image], numImages: 1, outputFormat: "png" },
      fal,
    );
    expect(job).toMatchObject({ status: "queued", model: editModel, id: "example-id" });
    expectCall(fetcher, 1, `https://queue.fal.run/${editModel}`, {
      method: "POST",
      headers: { authorization: "Key fake-fal-key", "content-type": "application/json" },
    });
    const body = JSON.parse(fetcher.mock.calls[0]![1].body as string);
    expect(body).toEqual({
      prompt: "Make it night",
      num_images: 1,
      output_format: "png",
      image_urls: [`data:image/png;base64,${png.toString("base64")}`, `data:image/png;base64,${png.toString("base64")}`],
    });
    fetcher.mockResolvedValueOnce(Response.json({ status: "COMPLETED", request_id: "example-id" }));
    fetcher.mockResolvedValueOnce(Response.json({ images: [{ url: media, content_type: "image/png" }] }));
    fetcher.mockResolvedValueOnce(new Response(png));
    await expect(falAdapter.poll(job, fal)).resolves.toMatchObject({
      status: "completed",
      outputs: [{ mediaType: "image/png" }],
    });
  });

  it("refuses bad images and options before any request", async () => {
    const { fetcher, falAdapter } = setup();
    const big = { bytes: new Uint8Array(10 * 1024 * 1024 + 1).fill(1), mediaType: "image/png" };
    const nineMb = new Uint8Array(9 * 1024 * 1024);
    nineMb.set(png);
    const tenMb = { bytes: nineMb, mediaType: "image/png" };
    for (const request of [
      { model: editModel, prompt: "x" },
      { model: editModel, prompt: "x", images: [] },
      { model: editModel, prompt: "x", images: Array(5).fill(image) },
      { model: editModel, prompt: "x", images: [{ ...image, mediaType: "image/jpeg" }] },
      { model: editModel, prompt: "x", images: [{ bytes: Uint8Array.from([1, 2, 3]), mediaType: "image/png" }] },
      { model: editModel, prompt: "x", images: [{ bytes: image.bytes, mediaType: "image/gif" }] },
      { model: editModel, prompt: "x", images: [big] },
      { model: editModel, prompt: "x", images: [tenMb, tenMb, tenMb] },
      { model: editModel, prompt: "x", images: [image], numImages: 5 },
      { model: editModel, prompt: "x", images: [image], imageSize: "huge" },
    ])
      await expect(falAdapter.submit(request, fal)).rejects.toMatchObject({ code: "invalid-input" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("maps a provider error and keeps text to image free of images", async () => {
    const { fetcher, falAdapter } = setup();
    fetcher.mockResolvedValueOnce(new Response("no", { status: 422 }));
    await expect(falAdapter.submit({ model: editModel, prompt: "x", images: [image] }, fal)).rejects.toMatchObject({
      code: "request-failed",
      status: 422,
    });
    await expect(falAdapter.submit({ model: falModel, prompt: "x", images: [image] }, fal)).rejects.toMatchObject({
      code: "invalid-input",
    });
  });
});

describe("Apple upscale", () => {
  const upscale = vi.fn();
  const apple = (withUpscale = true) =>
    createProviderRegistry({ appleSpeak: vi.fn(), ...(withUpscale ? { appleUpscale: upscale } : {}) }).get("apple")!;

  it("upscales one image through the on-device helper and returns PNG", async () => {
    upscale.mockResolvedValueOnce(Uint8Array.from(png));
    const job = await apple().submit({ model: "apple-upscale", images: [image], scale: 4 }, {});
    expect(job).toMatchObject({ status: "completed", model: "apple-upscale", outputs: [{ mediaType: "image/png" }] });
    expect(upscale).toHaveBeenCalledWith(expect.objectContaining({ mediaType: "image/png" }), 4, undefined);
  });

  it("refuses bad input, a bad helper answer and a missing helper", async () => {
    upscale.mockClear();
    for (const request of [
      { model: "apple-upscale" },
      { model: "apple-upscale", images: [image, image] },
      { model: "apple-upscale", images: [image], scale: 2 },
      { model: "apple-upscale", images: [image], prompt: "x" },
    ])
      await expect(apple().submit(request, {})).rejects.toMatchObject({ code: "invalid-input" });
    expect(upscale).not.toHaveBeenCalled();
    upscale.mockResolvedValueOnce(Uint8Array.from([1, 2, 3]));
    await expect(apple().submit({ model: "apple-upscale", images: [image] }, {})).rejects.toMatchObject({ code: "invalid-response" });
    await expect(apple(false).submit({ model: "apple-upscale", images: [image] }, {})).rejects.toMatchObject({ code: "unavailable" });
  });
});

describe("additional BYOK generation models", () => {
  const mp4 = () => new Response(Uint8Array.from([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]));

  it.each([0, 1, 2])("routes fal Veo with %i frames and downloads the video without sending the key", async (count) => {
    const { falAdapter, fetcher } = setup();
    const model = "fal-ai/veo3.1/fast";
    const variants = ["", "/image-to-video", "/first-last-frame-to-video"];
    const jobUrl = "https://queue.fal.run/fal-ai/veo3.1/requests/veo-id";
    fetcher.mockResolvedValueOnce(Response.json({
      request_id: "veo-id", status_url: `${jobUrl}/status`, response_url: jobUrl, cancel_url: `${jobUrl}/cancel`,
    }));
    const job = await falAdapter.submit({
      model, prompt: "Clouds moving", duration: 4, ...(count ? { images: Array.from({ length: count }, () => image) } : {}),
    }, fal);
    expect(fetcher.mock.calls[0][0]).toBe(`https://queue.fal.run/${model}${variants[count]}`);
    const input = JSON.parse(fetcher.mock.calls[0][1].body as string);
    expect(input).toMatchObject({ duration: "4s", generate_audio: false });
    if (count === 1) expect(input.image_url).toMatch(/^data:image\/png;base64,/);
    if (count === 2) expect(input.last_frame_url).toMatch(/^data:image\/png;base64,/);
    const url = "https://v3b.fal.media/files/test/video.mp4";
    fetcher.mockResolvedValueOnce(Response.json({ status: "COMPLETED" }))
      .mockResolvedValueOnce(Response.json({ video: { url, content_type: "video/mp4" } }))
      .mockResolvedValueOnce(mp4());
    await expect(falAdapter.poll(job, fal)).resolves.toMatchObject({ status: "completed", outputs: [{ mediaType: "video/mp4" }] });
    expectCall(fetcher, 4, url, { headers: {} });
  });

  it("maps Runway frames and downloads only from its documented CDN", async () => {
    const fetcher = vi.fn<FetchLike>();
    const adapter = createProviderRegistry({ fetch: fetcher }).get("runway")!;
    const options = { credential: { provider: "runway", key: "fixture" } } as const;
    const id = "de305d54-75b4-431b-adb2-eb6b9e546014";
    fetcher.mockResolvedValueOnce(Response.json({ id }));
    const job = await adapter.submit({ model: "veo3.1", prompt: "Move", images: [image, image], resolution: "1080p" }, options);
    expect(fetcher.mock.calls[0][0]).toBe("https://api.dev.runwayml.com/v1/image_to_video");
    expect(JSON.parse(fetcher.mock.calls[0][1].body as string)).toMatchObject({
      ratio: "1920:1080", audio: false, promptImage: [{ position: "first" }, { position: "last" }],
    });
    fetcher.mockResolvedValueOnce(Response.json({ id, status: "SUCCEEDED", output: ["https://localhost/private"] }));
    await expect(adapter.poll(job, options)).rejects.toMatchObject({ code: "invalid-response" });
    const url = "https://dnznrvs05pmza.cloudfront.net/output.mp4";
    fetcher.mockResolvedValueOnce(Response.json({ id, status: "SUCCEEDED", output: [url] })).mockResolvedValueOnce(mp4());
    await expect(adapter.poll(job, options)).resolves.toMatchObject({ outputs: [{ mediaType: "video/mp4" }] });
    expect(fetcher.mock.calls[3][0]).toBe(url);
    expect(fetcher.mock.calls[3][1].headers).toBeUndefined();
  });

  it("runs OpenAI speech, image generation and multipart edits", async () => {
    const fetcher = vi.fn<FetchLike>();
    const adapter = createProviderRegistry({ fetch: fetcher }).get("openai")!;
    const options = { credential: { provider: "openai", key: "fixture" } } as const;
    class SpeechSocket extends EventTarget {
      constructor(url: string, protocols: string[]) {
        super();
        expect(url).toContain("model=gpt-realtime-2.1-mini");
        expect(protocols).toEqual(["realtime", "openai-insecure-api-key.ek_fixture"]);
        queueMicrotask(() => this.dispatchEvent(new Event("open")));
      }
      send(message: string) {
        expect(JSON.parse(message)).toMatchObject({ type: "response.create" });
        for (const event of [
          { type: "response.output_audio.delta", delta: Buffer.from([1, 2]).toString("base64") },
          { type: "response.done", response: { status: "completed" } },
        ]) this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
      }
      close() {}
    }
    vi.stubGlobal("WebSocket", SpeechSocket);
    fetcher.mockResolvedValueOnce(Response.json({ value: "ek_fixture" }));
    try {
      await expect(adapter.submit({ model: "gpt-realtime-2.1-mini", prompt: "Hello" }, options))
        .resolves.toMatchObject({ outputs: [{ mediaType: "audio/wav", bytes: expect.any(Uint8Array) }] });
    } finally {
      vi.unstubAllGlobals();
    }
    for (const images of [undefined, [image]]) {
      fetcher.mockResolvedValueOnce(Response.json({ data: [{ b64_json: png.toString("base64") }] }));
      await expect(adapter.submit({ model: "gpt-image-2.6-sunburst", prompt: "A tree", ...(images ? { images } : {}) }, options))
        .resolves.toMatchObject({ outputs: [{ mediaType: "image/png" }] });
    }
    expect(fetcher.mock.calls[1][0]).toContain("/images/generations");
    expect(fetcher.mock.calls[2][0]).toContain("/images/edits");
    expect((fetcher.mock.calls[2][1].body as FormData).getAll("image[]")).toHaveLength(1);
  });

  it("reads Lyria music and selects ElevenLabs Sound Effects v3 explicitly", async () => {
    const { googleAdapter, elevenAdapter, fetcher } = setup();
    fetcher.mockResolvedValueOnce(Response.json({ steps: [audio(Buffer.from("ID3audio").toString("base64"))] }));
    await expect(googleAdapter.submit({ model: "lyria-3.5", prompt: "A piano solo" }, google))
      .resolves.toMatchObject({ model: "lyria-3.5", outputs: [{ mediaType: "audio/mpeg" }] });
    fetcher.mockResolvedValueOnce(mp3Response());
    await expect(elevenAdapter.submit({ model: "eleven_text_to_sound_v3", prompt: "Rain" }, eleven2))
      .resolves.toMatchObject({ model: "eleven_text_to_sound_v3" });
    expect(JSON.parse(fetcher.mock.calls[1][1].body as string)).toMatchObject({ model_id: "eleven_text_to_sound_v3" });
  });
});
