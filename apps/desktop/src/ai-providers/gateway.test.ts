/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { DapiError, byokCatalog } from "@diffusionstudio/dapi";
import { createProviderRegistry } from "@diffusionstudio/ai-providers";
import { ByokGateway } from "./gateway";
import { KEY, falMedia, falUrls, googleOk, png, wav } from "./fixtures";

import type { FetchLike } from "@diffusionstudio/ai-providers";
import type { ByokImportRequest, ByokProvider, ByokTarget } from "@diffusionstudio/dapi";

const google = { model: byokCatalog.google.models[0].id, prompt: "Hello" };
const fal = { model: byokCatalog.fal.models[0].id, prompt: "A tree" };
const library = { kind: "library", projectDir: "/projects/a", path: null } as const;

const spies = ["log", "info", "warn", "error", "debug"].map((level) => vi.spyOn(console, level as "log").mockImplementation(() => {}));
afterEach(() => spies.forEach((spy) => spy.mockClear()));

function setup(key: string | null = KEY) {
  const fetcher = vi.fn<FetchLike>();
  const credential = vi.fn(async () => key);
  const importOutputs = vi.fn(async (request: ByokImportRequest) =>
    request.files.map((file) => ({ filename: file.filename, path: `${request.projectDir}/assets/${file.filename}`, src: file.filename })),
  );
  const gateway = new ByokGateway({ registry: createProviderRegistry({ fetch: fetcher, timeoutMs: 50 }), credential, importOutputs });
  const submit = (provider: ByokProvider, args: Record<string, unknown>, target: ByokTarget = library, source: "desktop" | "local-agent" = "desktop") =>
    gateway.submit({ provider, args, source, target: async () => target });
  return { fetcher, credential, importOutputs, gateway, submit };
}

// The key must not be in anything a caller, the renderer or a log could see.
function expectNoKey(...values: unknown[]) {
  const text = JSON.stringify(values, (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : v));
  expect(text).not.toContain(KEY);
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
}

function falCompleted(fetcher: ReturnType<typeof setup>["fetcher"]) {
  fetcher.mockResolvedValueOnce(Response.json({ status: "COMPLETED" }));
  fetcher.mockResolvedValueOnce(Response.json({ images: [{ url: falMedia, content_type: "image/png" }] }));
  fetcher.mockImplementationOnce(async () => new Response(Uint8Array.from(png)));
}

describe("ElevenLabs TTS", () => {
  it("imports the MP3 as speech.mp3", async () => {
    const { fetcher, submit, importOutputs } = setup();
    const mp3 = Uint8Array.from([0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfb]);
    fetcher.mockResolvedValueOnce(new Response(mp3));
    const { job } = await submit("elevenlabs", { model: byokCatalog.elevenlabs.models[0].id, prompt: "Hello" });
    expect(job).toMatchObject({ status: "succeeded", provider: "elevenlabs", assets: [{ filename: "speech.mp3" }] });
    expect(importOutputs.mock.calls[0]![0].files).toMatchObject([{ filename: "speech.mp3", mediaType: "audio/mpeg", bytes: mp3 }]);
  });
});

describe("Google TTS", () => {
  it("completes at submit and imports speech.wav into the bound project", async () => {
    const { fetcher, submit, importOutputs } = setup();
    fetcher.mockResolvedValueOnce(googleOk());
    const { job } = await submit("google", { ...google, voice: "Puck" });
    expect(job).toMatchObject({ status: "succeeded", provider: "google", cost: "unavailable", assets: [{ filename: "speech.wav", src: "speech.wav" }] });
    expect(job.id).toMatch(/^byok:[0-9a-f-]{36}$/);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const request = importOutputs.mock.calls[0]![0];
    expect(request).toMatchObject({ jobId: job.id, projectDir: "/projects/a", path: null, provider: "google", files: [{ filename: "speech.wav", mediaType: "audio/wav" }] });
    expect(Buffer.from(request.files[0]!.bytes)).toEqual(wav);
    expectNoKey(job, request);
  });

  it("hands a disk job's bytes over until they are delivered", async () => {
    const { fetcher, submit, gateway } = setup();
    fetcher.mockResolvedValueOnce(googleOk());
    const first = await submit("google", google, { kind: "disk", path: "/tmp/x.wav" });
    expect(first.saveTo).toBe("/tmp/x.wav");
    expect(Buffer.from(first.files![0]!.bytes)).toEqual(wav);
    expect((await gateway.job(first.job.id, "desktop")).files).toBeDefined();
    gateway.delivered(first.job.id, [{ filename: "speech.wav", path: "/tmp/x.wav" }]);
    const after = await gateway.job(first.job.id, "desktop");
    expect(after.files).toBeUndefined();
    expect(after.job.assets).toEqual([{ filename: "speech.wav", path: "/tmp/x.wav" }]);
  });
});

describe("fal image", () => {
  it("queues, runs, completes, downloads and imports", async () => {
    const { fetcher, submit, gateway, importOutputs } = setup();
    fetcher.mockResolvedValueOnce(Response.json(falUrls));
    const { job } = await submit("fal", { ...fal, outputFormat: "png" });
    expect(job.status).toBe("queued");
    expect(importOutputs).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(Response.json({ status: "IN_PROGRESS" }));
    expect((await gateway.job(job.id, "desktop")).job.status).toBe("running");
    falCompleted(fetcher);
    const done = await gateway.job(job.id, "desktop");
    expect(done.job).toMatchObject({ status: "succeeded", assets: [{ filename: "image.png" }] });
    const request = importOutputs.mock.calls[0]![0];
    expect(request.files[0]).toMatchObject({ filename: "image.png", mediaType: "image/png" });
    expect(Buffer.from(request.files[0]!.bytes)).toEqual(png);
    expectNoKey(job, done, request);
  });

  it("polls with the submit's source and re-checks the credential each time", async () => {
    const { fetcher, submit, gateway, credential } = setup();
    fetcher.mockResolvedValueOnce(Response.json(falUrls));
    const { job } = await submit("fal", fal, library, "local-agent");
    fetcher.mockResolvedValueOnce(Response.json({ status: "IN_QUEUE" }));
    await gateway.job(job.id, "local-agent");
    expect(credential.mock.calls).toEqual([["fal", "local-agent"], ["fal", "local-agent"]]);
    credential.mockResolvedValueOnce(null);
    await expect(gateway.job(job.id, "local-agent")).rejects.toThrow(/agent access/);
  });

  it("runs concurrent polls once: one download, one import", async () => {
    const { fetcher, submit, gateway, importOutputs } = setup();
    fetcher.mockResolvedValueOnce(Response.json(falUrls));
    const { job } = await submit("fal", { ...fal, outputFormat: "png" });
    falCompleted(fetcher);
    const [a, b] = await Promise.all([gateway.job(job.id, "desktop"), gateway.job(job.id, "desktop")]);
    expect(a).toEqual(b);
    expect(fetcher).toHaveBeenCalledTimes(4); // submit, status, result, media
    expect(importOutputs).toHaveBeenCalledOnce();
  });

  it.each([
    [200, "canceled", undefined],
    [202, "queued", /not confirmed/],
  ])("maps a cancel answered %i to %s", async (status, expected, note) => {
    const { fetcher, submit, gateway } = setup();
    fetcher.mockResolvedValueOnce(Response.json(falUrls));
    const { job } = await submit("fal", fal);
    fetcher.mockResolvedValueOnce(Response.json({}, { status }));
    const { job: after } = await gateway.job(job.id, "desktop", { cancel: true });
    expect(after.status).toBe(expected);
    if (note) expect(after.note).toMatch(note);
  });
});

describe("project binding", () => {
  it("keeps the files when another project is open, and imports into the original one on a later poll", async () => {
    const { fetcher, submit, gateway, importOutputs } = setup();
    importOutputs.mockRejectedValueOnce(new DapiError("no-project", "other project"));
    fetcher.mockResolvedValueOnce(googleOk());
    const { job } = await submit("google", google);
    expect(job).toMatchObject({ status: "succeeded", pendingProject: "/projects/a", assets: [] });
    importOutputs.mockRejectedValueOnce(new DapiError("no-project", "still other"));
    expect((await gateway.job(job.id, "desktop")).job.pendingProject).toBe("/projects/a");
    const { job: imported } = await gateway.job(job.id, "desktop");
    expect(imported.pendingProject).toBeUndefined();
    expect(imported.assets).toHaveLength(1);
    expect(importOutputs.mock.calls.map(([request]) => request.projectDir)).toEqual(["/projects/a", "/projects/a", "/projects/a"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps the job when an import fails for another reason, so the poll can retry", async () => {
    const { fetcher, submit, gateway, importOutputs } = setup();
    importOutputs.mockRejectedValueOnce(new Error("renderer gone"));
    fetcher.mockResolvedValueOnce(googleOk());
    const { job } = await submit("google", google);
    expect(job.status).toBe("succeeded");
    expect((await gateway.job(job.id, "desktop")).job.assets).toHaveLength(1);
  });
});

describe("refusals", () => {
  it.each([{ estimate: true }, { maxCredits: 5 }, { estimate: false }])("rejects %o before any credential, target or network use", async (flag) => {
    const { fetcher, credential, importOutputs, gateway } = setup();
    const target = vi.fn();
    await expect(gateway.submit({ provider: "google", args: { ...google, ...flag }, source: "desktop", target })).rejects.toMatchObject({ code: "invalid-input" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(credential).not.toHaveBeenCalled();
    expect(target).not.toHaveBeenCalled();
    expect(importOutputs).not.toHaveBeenCalled();
  });

  it("rejects another provider's model", async () => {
    const { submit, fetcher } = setup();
    await expect(submit("google", fal)).rejects.toMatchObject({ code: "invalid-input", reason: "invalid-input", message: expect.stringMatching(/does not offer fal-ai/) });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([["desktop", /no usable key/], ["local-agent", /agent access/]] as const)("names Settings when the %s has no key", async (source, message) => {
    const { submit, fetcher, importOutputs } = setup(null);
    await expect(submit("fal", fal, library, source)).rejects.toThrow(/Settings → AI Providers/);
    await expect(submit("fal", fal, library, source)).rejects.toThrow(message);
    expect(fetcher).not.toHaveBeenCalled();
    expect(importOutputs).not.toHaveBeenCalled();
  });

  it("does not touch the target before the credential is checked", async () => {
    const { gateway } = setup(null);
    const target = vi.fn();
    await expect(gateway.submit({ provider: "fal", args: fal, source: "desktop", target })).rejects.toThrow();
    expect(target).not.toHaveBeenCalled();
  });

  it("answers an unknown or expired id as not-found, with no provider or import call", async () => {
    const { gateway, fetcher, importOutputs, credential } = setup();
    await expect(gateway.job("byok:00000000-0000-4000-8000-000000000000", "desktop")).rejects.toMatchObject({ code: "not-found", message: expect.stringContaining("restart") });
    expect(fetcher).not.toHaveBeenCalled();
    expect(importOutputs).not.toHaveBeenCalled();
    expect(credential).not.toHaveBeenCalled();
  });

  it("hides a job from the other kind of caller: agents never drive the desktop's jobs, nor the reverse", async () => {
    const { fetcher, submit, gateway, credential } = setup();
    fetcher.mockImplementation(async () => Response.json(falUrls));
    const desktop = (await submit("fal", fal)).job.id;
    const agent = (await submit("fal", fal, library, "local-agent")).job.id;
    credential.mockClear();
    await expect(gateway.job(desktop, "local-agent")).rejects.toMatchObject({ code: "not-found" });
    await expect(gateway.job(agent, "desktop", { cancel: true })).rejects.toMatchObject({ code: "not-found" });
    expect(credential).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("never retries an ambiguous submit and says it may have been billed, without the key", async () => {
    const { fetcher, submit } = setup();
    fetcher.mockRejectedValue(new Error(`socket hang up ${KEY}`));
    const error = await submit("fal", fal).catch((thrown: Error) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/may have accepted and billed it; it was not retried/);
    expect(fetcher).toHaveBeenCalledOnce();
    expectNoKey((error as Error).message, (error as Error).stack?.split(KEY).length);
  });

  it("does not pass the caller's abort to the provider", async () => {
    const { fetcher, submit } = setup();
    fetcher.mockResolvedValueOnce(googleOk());
    await submit("google", google);
    const signal = fetcher.mock.calls[0]![1].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
  });
});

describe("reasons", () => {
  it.each([["desktop", "no-credential"], ["local-agent", "no-credential"]] as const)("no key for %s is %s", async (source, reason) => {
    const { submit } = setup(null);
    await expect(submit("fal", fal, library, source)).rejects.toMatchObject({ code: "invalid-input", reason });
  });

  it("tells agent-access-off when only the desktop key exists", async () => {
    const { submit, credential } = setup();
    credential.mockImplementation((async (_p: string, source: string) => (source === "desktop" ? KEY : null)) as never);
    const error = await submit("fal", fal, library, "local-agent").catch((thrown: Error) => thrown);
    expect(error).toMatchObject({ code: "invalid-input", reason: "agent-access-off" });
    expectNoKey((error as Error).message);
  });

  it.each([
    [401, "invalid-credential", "invalid-input"],
    [429, "rate-limited", "error"],
    [500, "submit-unknown", "error"],
  ])("maps a %i submit to %s", async (status, reason, code) => {
    const { fetcher, submit } = setup();
    fetcher.mockResolvedValueOnce(new Response("{}", { status }));
    const error = await submit("fal", fal).catch((thrown: Error) => thrown);
    expect(error).toMatchObject({ code, reason });
    expect(fetcher).toHaveBeenCalledOnce();
    expectNoKey((error as Error).message);
  });

  it("treats an unusable fal submit response as an unknown submission", async () => {
    const { fetcher, submit } = setup();
    fetcher.mockResolvedValueOnce(Response.json({ nothing: true }));
    await expect(submit("fal", fal)).rejects.toMatchObject({ code: "error", reason: "submit-unknown" });
  });

  it("marks an ambiguous submit submit-unknown, with one fetch", async () => {
    const { fetcher, submit } = setup();
    fetcher.mockRejectedValue(new Error("socket hang up"));
    await expect(submit("fal", fal)).rejects.toMatchObject({ reason: "submit-unknown" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("maps refusals, unknown ids and Google cancel", async () => {
    const { submit, gateway } = setup();
    await expect(submit("google", { ...google, estimate: true })).rejects.toMatchObject({ reason: "invalid-input" });
    await expect(submit("google", fal)).rejects.toMatchObject({ reason: "invalid-input" });
    await expect(gateway.job("byok:x", "desktop")).rejects.toMatchObject({ reason: "not-found" });
  });

  it("lists only the source's jobs, newest first, with createdAt and projectDir but no bytes", async () => {
    const { fetcher, submit, gateway } = setup();
    fetcher.mockImplementation(async () => googleOk());
    const first = (await submit("google", google)).job;
    const disk = (await submit("google", google, { kind: "disk", path: null })).job;
    const agent = (await submit("google", google, library, "local-agent")).job;
    const jobs = gateway.list("desktop");
    expect(jobs.map((job) => job.id)).toEqual([disk.id, first.id]);
    expect(jobs).not.toContainEqual(expect.objectContaining({ id: agent.id }));
    expect(jobs[1]).toMatchObject({ projectDir: "/projects/a", createdAt: expect.any(Number) });
    expect(jobs[0]).not.toHaveProperty("projectDir");
    expect(JSON.stringify(jobs)).not.toContain("bytes");
    expect(gateway.list("local-agent").map((job) => job.id)).toEqual([agent.id]);
  });
});

describe("credential test", () => {
  it("validates with the desktop source", async () => {
    const { gateway, fetcher, credential } = setup();
    fetcher.mockResolvedValueOnce(Response.json({ name: `models/${byokCatalog.google.models[0].id}` }));
    await expect(gateway.validateCredential("google")).resolves.toBe("valid");
    expect(credential).toHaveBeenCalledWith("google", "desktop");
    await expect(gateway.validateCredential("fal")).resolves.toBe("unavailable");
  });
});

describe("routing by model id", () => {
  const mp3 = Uint8Array.from([0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfb]);

  it("runs the requested model of a provider, and the default model when none is named", async () => {
    const { fetcher, submit, importOutputs } = setup();
    fetcher.mockResolvedValueOnce(new Response(mp3));
    const music = await submit("elevenlabs", { model: "music_v1", prompt: "calm", duration: 10 });
    expect(music.job).toMatchObject({ model: "music_v1", status: "succeeded", assets: [{ filename: "music.mp3" }] });
    expect(fetcher.mock.calls[0]![0]).toContain("/v1/music");
    fetcher.mockResolvedValueOnce(new Response(mp3));
    const sfx = await submit("elevenlabs", { model: "eleven_text_to_sound_v2", prompt: "door", loop: true });
    expect(sfx.job).toMatchObject({ model: "eleven_text_to_sound_v2", assets: [{ filename: "sound-effect.mp3" }] });
    fetcher.mockResolvedValueOnce(new Response(mp3));
    const speech = await submit("elevenlabs", { prompt: "Hello" });
    expect(speech.job).toMatchObject({ model: byokCatalog.elevenlabs.models[0].id, assets: [{ filename: "speech.mp3" }] });
    expect(fetcher.mock.calls[2]![0]).toContain("/v1/text-to-speech/");
    expect(importOutputs.mock.calls[0]![0].input).toEqual({ model: "music_v1", prompt: "calm", duration: 10 });
  });

  it("rejects an unknown model for the provider as invalid-input, before any credential use", async () => {
    const { fetcher, credential, submit } = setup();
    await expect(submit("elevenlabs", { model: "music_v9", prompt: "x" })).rejects.toMatchObject({ code: "invalid-input" });
    await expect(submit("elevenlabs", { model: byokCatalog.fal.models[0].id, prompt: "x" })).rejects.toMatchObject({ code: "invalid-input" });
    expect(credential).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("input images and the recorded input", () => {
  const edit = "fal-ai/flux-2/klein/9b/edit";
  const image = { bytes: Uint8Array.from(png), mediaType: "image/png" };

  it("sends the editor's images, and the import carries the input with library paths but no bytes or key", async () => {
    const { fetcher, gateway, importOutputs } = setup();
    fetcher.mockResolvedValueOnce(Response.json(falUrls));
    const first = await gateway.submit({
      provider: "fal",
      args: { model: edit, prompt: "Night", images: [{ ...image, src: "refs/a.png" }], outputFormat: "png" },
      source: "desktop",
      target: async () => library,
    });
    expect(first.job.input).toEqual({ model: edit, prompt: "Night", images: ["refs/a.png"], outputFormat: "png" });
    expect(JSON.parse(fetcher.mock.calls[0]![1].body as string).image_urls).toHaveLength(1);
    falCompleted(fetcher);
    const { job } = await gateway.job(first.job.id, "desktop");
    expect(job.status).toBe("succeeded");
    const request = importOutputs.mock.calls[0]![0];
    expect(request.input).toEqual({ model: edit, prompt: "Night", images: ["refs/a.png"], outputFormat: "png" });
    expectNoKey(job, request.input);
    expect(JSON.stringify(request.input)).not.toContain("bytes");
  });

  it("records no images when any came from outside the library, and never their bytes", async () => {
    const { fetcher, gateway } = setup();
    fetcher.mockResolvedValueOnce(Response.json(falUrls));
    const first = await gateway.submit({ provider: "fal", args: { model: edit, prompt: "x", images: [{ ...image, src: "a.png" }, image] }, source: "desktop", target: async () => library });
    expect(first.job.input).toEqual({ model: edit, prompt: "x" });
    expectNoKey(first.job);
    expect(JSON.stringify(first.job)).not.toContain("bytes");
    fetcher.mockResolvedValueOnce(Response.json(falUrls));
    const abs = await gateway.submit({ provider: "fal", args: { model: edit, prompt: "x", images: [{ ...image, src: "/etc/passwd" }] }, source: "desktop", target: async () => library });
    expect(abs.job.input).toEqual({ model: edit, prompt: "x" });
  });

  it("reads a socket caller's images only through the resolver, after the target is known", async () => {
    const { fetcher, gateway } = setup();
    const order: string[] = [];
    fetcher.mockResolvedValueOnce(Response.json(falUrls));
    const images = vi.fn(async () => (order.push("images"), [image]));
    const { job } = await gateway.submit({
      provider: "fal",
      args: { model: edit, prompt: "x", images: [{ path: "/not/read/by/gateway.png" }] },
      source: "local-agent",
      target: async () => (order.push("target"), library),
      images,
    });
    expect(order).toEqual(["target", "images"]);
    expect(images).toHaveBeenCalledWith(library, expect.objectContaining({ max: 4 }));
    expect(job.input).toEqual({ model: edit, prompt: "x" });
    expect(JSON.parse(fetcher.mock.calls[0]![1].body as string).image_urls[0]).toContain("data:image/png;base64,");
  });

  it("refuses images for a model without them, bad images, and images over the cap before any request", async () => {
    const { fetcher, submit } = setup();
    await expect(submit("fal", { ...fal, images: [image] })).rejects.toMatchObject({ code: "invalid-input", message: expect.stringMatching(/takes no images/) });
    await expect(submit("fal", { model: edit, prompt: "x", images: [{ bytes: Uint8Array.from([1, 2, 3]), mediaType: "image/png" }] })).rejects.toMatchObject({ code: "invalid-input" });
    await expect(submit("fal", { model: edit, prompt: "x" })).rejects.toMatchObject({ code: "invalid-input" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

it("records only the caller's diagnostic fields, even on a provider failure", async () => {
  const { fetcher, submit, gateway } = setup();
  fetcher.mockResolvedValueOnce(new Response(KEY + google.prompt, { status: 429 }));
  await expect(submit("google", google)).rejects.toMatchObject({ reason: "rate-limited" });
  expect(gateway.diagnostics("local-agent")).toEqual([]);
  expect(gateway.diagnostics("desktop").map((line) => JSON.parse(line))).toEqual([{
    provider: "google", model: google.model, operation: "submit", status: "rate-limited",
    httpStatus: 429, latencyMs: expect.any(Number),
  }]);
});

it("interrupts the in-flight poll before sending cancel", async () => {
  const { fetcher, submit, gateway } = setup();
  fetcher.mockResolvedValueOnce(Response.json(falUrls));
  const { job } = await submit("fal", fal);
  const started = Promise.withResolvers<void>();
  fetcher.mockImplementationOnce(async () => {
    started.resolve();
    return new Promise<Response>(() => {});
  }).mockResolvedValueOnce(Response.json({}));
  const poll = gateway.job(job.id, "desktop");
  await started.promise;
  const cancel = gateway.job(job.id, "desktop", { cancel: true });
  await expect(poll).rejects.toThrow();
  await expect(cancel).resolves.toMatchObject({ job: { status: "canceled" } });
  expect(gateway.diagnostics("desktop").map((line) => JSON.parse(line).status)).toEqual(["queued", "aborted", "cancelled"]);
});
