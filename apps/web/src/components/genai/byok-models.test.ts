import { describe, expect, it } from "vitest";

import { IMAGE_SIZE, aspectOf, byokCloudOptions, byokModes, byokOption, byokProvidersForMode, byokRequest, byokTarget, canEditImages, canRerun, canUpscale, cloudJob, inputToConfig } from "./byok-models";
import { MODEL_OPTIONS } from "./config";

import type { GenerationConfig } from "./types";

const klein = MODEL_OPTIONS.find((o) => o.id === "flux-2-klein")!;
const config = (patch: Partial<GenerationConfig>): GenerationConfig => ({ mode: "IMAGE", model: "flux-2-klein", prompt: "a fox", ...patch });

describe("image size and aspect ratio", () => {
  it("maps both ways for every ratio the Cloud menu offers", () => {
    for (const [ratio, size] of Object.entries(IMAGE_SIZE)) expect(aspectOf(size)).toBe(ratio);
    expect(aspectOf("square")).toBe("1:1");
    expect(aspectOf("nope")).toBeUndefined();
  });
});

describe("models of enabled providers", () => {
  it("lists nothing without the provider, and the Cloud entries with it", () => {
    expect(byokCloudOptions("IMAGE", ["google", "elevenlabs"])).toEqual([]);
    expect(byokCloudOptions("IMAGE", ["fal"]).map((o) => [o.id, o.name, o.icon])).toEqual([["flux-2-klein", klein.name, klein.icon]]);
    expect(byokCloudOptions("AUDIO", ["elevenlabs"]).map((o) => o.id)).toEqual(["elevenlabs-music", "elevenlabs-sfx"]);
    expect(byokCloudOptions("VIDEO", ["fal", "elevenlabs", "apple", "google"]).map((o) => o.id)).toEqual(["veo-3.1-fast"]);
  });

  it("covers the modes the enabled providers run", () => {
    expect(byokModes(["fal"])).toEqual(["IMAGE", "VIDEO"]);
    expect(byokModes(["elevenlabs"]).sort()).toEqual(["AUDIO", "VOICE"]);
    expect(byokModes(["apple"])).toEqual(["VOICE"]);
  });

  it("identifies the providers for each Generate mode before any keys are enabled", () => {
    expect(byokProvidersForMode("IMAGE")).toEqual(["fal", "openai"]);
    expect(byokProvidersForMode("VIDEO")).toEqual(["fal", "runway"]);
    expect(byokProvidersForMode("VOICE")).toEqual(["google", "elevenlabs", "apple", "openai"]);
    expect(byokProvidersForMode("AUDIO")).toEqual(["google", "elevenlabs"]);
  });

  it("takes the Cloud references up to the edit model's, and no resolution", () => {
    expect(byokOption(klein, ["fal"])).toMatchObject({ references: 4, resolutions: undefined, counts: [1, 2, 3, 4] });
  });

  it("gives music and sound effects a length within the catalog's range", () => {
    const [music, sfx] = byokCloudOptions("AUDIO", ["elevenlabs"]);
    expect(music!.durationRange).toMatchObject({ min: 3, max: 600, default: 30 });
    expect(sfx!.durationRange).toMatchObject({ min: 1, max: 30 });
    expect(sfx!.durationRange!.presets.every((s) => s >= 1 && s <= 30)).toBe(true);
  });
});

describe("byokRequest", () => {
  it("maps the menus to fal's fields with the catalog defaults", () => {
    const { input, provider } = byokRequest(config({ aspectRatio: "9:16", count: 3 }), 0, ["fal"])!;
    expect(provider).toBe("fal");
    expect(input).toEqual({ model: "fal-ai/flux-2/klein/9b", prompt: "a fox", imageSize: "portrait_16_9", numImages: 3, outputFormat: "jpeg" });
  });

  it("switches to the edit model once images are attached", () => {
    expect(byokRequest(config({}), 2, ["fal"])!.input).toMatchObject({ model: "fal-ai/flux-2/klein/9b/edit", outputFormat: "png" });
    expect(byokTarget("flux-2-klein", 1, ["google"])).toBeUndefined();
  });

  it("keeps the length within the catalog's range", () => {
    const music = { mode: "AUDIO", model: "elevenlabs-music" } as const;
    expect(byokRequest(config({ ...music, duration: 9999 }), 0, ["elevenlabs"])!.input).toEqual({ model: "music_v1", prompt: "a fox", duration: 600 });
    expect(byokRequest(config({ ...music }), 0, ["elevenlabs"])!.input.duration).toBe(30);
    const sfx = byokRequest(config({ mode: "AUDIO", model: "elevenlabs-sfx", duration: 100 }), 0, ["elevenlabs"])!.input;
    expect(sfx).toEqual({ model: "eleven_text_to_sound_v3", prompt: "a fox", duration: 30 });
  });

  it("is undefined when no enabled provider runs the model", () => {
    expect(byokRequest(config({}), 0, ["google"])).toBeUndefined();
  });
});

describe("rerun input round trip", () => {
  it("a request, kept on an asset, gives back the settings it was made with", () => {
    const made = config({ aspectRatio: "3:4", count: 2 });
    const stored = byokRequest(made, 0, ["fal"])!.input as { model: string; prompt: string };
    expect(inputToConfig(stored)).toEqual({ mode: "IMAGE", model: "flux-2-klein", prompt: "a fox", aspectRatio: "3:4", count: 2, duration: undefined });
    // ...and asking the same of the provider again gives the same request.
    expect(byokRequest(inputToConfig(stored)!, 0, ["fal"])!.input).toEqual(stored);
    const music = byokRequest(config({ mode: "AUDIO", model: "elevenlabs-music", duration: 60 }), 0, ["elevenlabs"])!.input as { model: string };
    expect(byokRequest(inputToConfig(music)!, 0, ["elevenlabs"])!.input).toEqual(music);
  });

  it("has no prompt-box settings for an upscale or a voice", () => {
    expect(inputToConfig({ model: "apple-upscale", images: ["a.png"], scale: 4 })).toBeUndefined();
    expect(inputToConfig({ model: "apple-speech", prompt: "hi" })).toBeUndefined();
  });
});

describe("command availability", () => {
  const prompts = (byok: boolean, enabled: Parameters<typeof canEditImages>[0]) => !byok || canEditImages(enabled);

  it("edit with prompt: Cloud always, BYOK only with fal", () => {
    expect(prompts(false, [])).toBe(true);
    expect(prompts(true, [])).toBe(false);
    expect(prompts(true, ["google", "elevenlabs", "apple"])).toBe(false);
    expect(prompts(true, ["fal"])).toBe(true);
  });

  it("upscale: Cloud for any media, BYOK for images when Apple can", () => {
    expect(canUpscale(false, false, true)).toBe(true);
    expect(canUpscale(true, false, false)).toBe(false);
    expect(canUpscale(true, true, false)).toBe(true);
    expect(canUpscale(true, true, true)).toBe(false);
  });

  it("rerun and reuse: each mode sees only its own assets", () => {
    const cloud = { job: "job_1" };
    const own = { job: "byok:1", byok: { model: "x" } };
    expect([canRerun(false, cloud), canRerun(false, own), canRerun(false, {})]).toEqual([true, false, false]);
    expect([canRerun(true, cloud), canRerun(true, own), canRerun(true, undefined)]).toEqual([false, true, false]);
    expect(cloudJob(own)).toBeUndefined();
    expect(cloudJob(cloud)).toBe("job_1");
  });
});

it("maps each newly available editor model into its provider request", () => {
  const video = { mode: "VIDEO", prompt: "Moving clouds", duration: 4, aspectRatio: "9:16", generateAudio: true } as const;
  expect(byokRequest({ ...video, model: "veo-3.1-fast" }, 2, ["fal"])?.input).toMatchObject({
    model: "fal-ai/veo3.1/fast", duration: 4, aspectRatio: "9:16", generateAudio: true,
  });
  expect(byokRequest({ ...video, model: "veo-3.1", resolution: "1080p" }, 0, ["runway"])?.input).toMatchObject({
    model: "veo3.1", duration: 8, resolution: "1080p",
  });
  expect(byokRequest(config({ model: "gpt-image-2.5-sunburst", aspectRatio: "4:3" }), 1, ["openai"])?.input).toMatchObject({
    model: "gpt-image-2.6-sunburst", imageSize: "1536x1152",
  });
  expect(byokRequest(config({ model: "elevenlabs-music", duration: 15 }), 0, ["google", "elevenlabs"])?.input)
    .toEqual({ model: "lyria-3.5", prompt: "a fox" });
});
