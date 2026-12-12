/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// BYOK in the Cloud's prompt-box menus (Image and Audio, like Voice in
// ./byok-voice): the Cloud entries of the models an enabled provider offers,
// and what a config asks of them. Pure: the catalog decides, nothing is hardcoded per provider.

import { BYOK_PROVIDER_IDS, byokCatalog, byokFindModel, isByokJobId } from "@diffusionstudio/dapi";

import { MODEL_OPTIONS } from "./config";

import type { ByokInput, ByokProvider } from "@diffusionstudio/dapi";
import type { AspectRatio, ModelOption, PromptMode } from "./config";
import type { GenerationConfig } from "./types";

type CatalogModel = (typeof byokCatalog)[ByokProvider]["models"][number];
type Spec = { min?: number; max?: number; default?: number; values?: readonly string[] };
const specs = (model: CatalogModel) => model.input as Record<string, Spec | undefined>;

/** The Cloud prompt-box entry and mode a catalog capability appears as. */
const SURFACE: Record<CatalogModel["capability"], { cloud?: string; mode?: PromptMode }> = {
  "text-to-image": { cloud: "flux-2-klein", mode: "IMAGE" },
  "image-edit": { cloud: "flux-2-klein", mode: "IMAGE" },
  "text-to-speech": { mode: "VOICE" },
  "text-to-music": { cloud: "elevenlabs-music", mode: "AUDIO" },
  "text-to-sfx": { cloud: "elevenlabs-sfx", mode: "AUDIO" },
  "image-upscale": {},
  "text-to-video": { cloud: "veo-3.1-fast", mode: "VIDEO" },
};

/** fal's image sizes by the Cloud's aspect ratios ("square" is the same ratio at a lower size). */
export const IMAGE_SIZE: Record<AspectRatio, string> = {
  "1:1": "square_hd",
  "3:4": "portrait_4_3",
  "9:16": "portrait_16_9",
  "4:3": "landscape_4_3",
  "16:9": "landscape_16_9",
};

export const aspectOf = (imageSize: unknown): AspectRatio | undefined =>
  imageSize === "square" ? "1:1" : (Object.keys(IMAGE_SIZE) as AspectRatio[]).find((ratio) => IMAGE_SIZE[ratio] === imageSize);

const surface = (model: CatalogModel) => model.id === "gpt-image-2.6-sunburst"
  ? { cloud: "gpt-image-2.5-sunburst", mode: "IMAGE" as const }
  : model.id === "veo3.1" ? { cloud: "veo-3.1", mode: "VIDEO" as const } : SURFACE[model.capability];

const offered = (enabled: readonly ByokProvider[]) =>
  enabled.flatMap((provider) => byokCatalog[provider].models.map((model) => ({ provider, model })));

/** The prompt-box modes the enabled providers cover. */
export const byokModes = (enabled: readonly ByokProvider[]): PromptMode[] => [
  ...new Set(offered(enabled).flatMap(({ model }) => surface(model).mode ?? [])),
];

export const byokProvidersForMode = (mode: PromptMode): ByokProvider[] =>
  BYOK_PROVIDER_IDS.filter((provider) => byokModes([provider]).includes(mode));

/** Whether an enabled provider can edit images (what "Edit with prompt" and references need). */
export const canEditImages = (enabled: readonly ByokProvider[]) => offered(enabled).some(({ model }) => model.capability === "image-edit" || model.id === "gpt-image-2.6-sunburst");

/** The provider and catalog model that run a Cloud entry: its edit model once images are attached. */
export function byokTarget(cloud: string, images: number, enabled: readonly ByokProvider[]) {
  const mine = offered(enabled).filter(({ model }) => surface(model).cloud === cloud);
  return mine.find(({ model }) => model.capability === "text-to-video" || model.id === "gpt-image-2.6-sunburst" || (model.capability === "image-edit") === (images > 0));
}

/** The Cloud entry as BYOK offers it: no resolution, references up to the edit model's, a length within the catalog's range. */
export function byokOption(option: ModelOption, enabled: readonly ByokProvider[]): ModelOption | undefined {
  const base = byokTarget(option.id, 0, enabled);
  if (!base) return undefined;
  if (base.model.capability === "text-to-video") return {
    ...option, name: base.model.displayName, resolutions: [...base.model.input.resolution.values],
    durations: [...base.model.input.duration.values], resolutionDurations: { "1080p": [8] },
  };
  if (base.model.id === "lyria-3.5") return { ...option, name: base.model.displayName, icon: "large-google", durationRange: undefined };
  if (base.model.id === "gpt-image-2.6-sunburst") {
    return { ...option, name: base.model.displayName, counts: [1], resolutions: undefined,
      references: base.model.input.images.max, aspectRatios: ["1:1", "4:3", "3:4"] };
  }
  const edit = byokTarget(option.id, 1, enabled);
  const length = specs(base.model).duration;
  let durationRange = option.durationRange;
  if (length?.min !== undefined && length.max !== undefined) {
    const min = Math.ceil(length.min);
    const presets = (option.durationRange?.presets ?? [5, 10, 20, 30]).filter((s) => s >= min && s <= length.max!);
    durationRange = { min, max: length.max, default: Math.min(length.max, Math.max(min, option.durationRange?.default ?? presets[0] ?? min)), presets };
  }
  return { ...option, resolutions: undefined, references: Math.min(option.references ?? 0, edit ? specs(edit.model).images?.max ?? 0 : 0), durationRange };
}

/** The Cloud's model-menu entries of a mode that the enabled providers can run. */
export const byokCloudOptions = (mode: PromptMode, enabled: readonly ByokProvider[]): ModelOption[] =>
  MODEL_OPTIONS.filter((option) => option.mode === mode).flatMap((option) => byokOption(option, enabled) ?? []);

/**
 * What `config` asks of the provider: its model's fields, from the menus'
 * values and the catalog's defaults. `images` is how many are attached (their
 * bytes are added by the caller); undefined when no enabled provider runs the model.
 */
export function byokRequest(config: GenerationConfig, images: number, enabled: readonly ByokProvider[]) {
  const target = byokTarget(config.model, images, enabled);
  const option = MODEL_OPTIONS.find((o) => o.id === config.model);
  if (!target || !option) return undefined;
  const spec = specs(target.model);
  const input: Record<string, unknown> = { model: target.model.id, prompt: config.prompt };
  if (target.model.capability === "text-to-video") {
    const fields = target.model.input;
    input.aspectRatio = fields.aspectRatio.values.find((ratio) => ratio === config.aspectRatio) ?? fields.aspectRatio.default;
    input.resolution = fields.resolution.values.find((resolution) => resolution === config.resolution) ?? fields.resolution.default;
    input.duration = input.resolution === "1080p" ? 8
      : fields.duration.values.find((seconds) => seconds === config.duration) ?? fields.duration.default;
    input.generateAudio = config.generateAudio ?? fields.generateAudio.default;
  }
  if (target.model.id === "gpt-image-2.6-sunburst") {
    input.imageSize = config.aspectRatio === "4:3" ? "1536x1152" : config.aspectRatio === "3:4" ? "1152x1536" : "1024x1024";
  } else if (spec.imageSize) input.imageSize = IMAGE_SIZE[config.aspectRatio ?? "16:9"];
  if (spec.numImages) input.numImages = Math.min(spec.numImages.max ?? 1, config.count ?? spec.numImages.default ?? 1);
  if (spec.outputFormat) input.outputFormat = spec.outputFormat.default;
  const range = byokOption(option, enabled)?.durationRange;
  if (spec.duration && range) input.duration = Math.max(range.min, Math.min(range.max, config.duration ?? range.default));
  return { ...target, input };
}

/** The provider whose catalog has this model id. */
export const byokProviderOf = (model: unknown) =>
  BYOK_PROVIDER_IDS.find((provider) => byokFindModel(provider, model));

/** The prompt box as a past BYOK request set it (before `fitToModel`); undefined for one it does not make (upscale, voice without a prompt). */
export function inputToConfig(input: ByokInput): GenerationConfig | undefined {
  const provider = byokProviderOf(input.model);
  const model = provider && byokFindModel(provider, input.model);
  const entry = model && surface(model);
  if (!entry?.cloud || !entry.mode || !input.prompt) return undefined;
  return {
    mode: entry.mode,
    model: entry.cloud as GenerationConfig["model"],
    prompt: input.prompt,
    aspectRatio: entry.mode === "VIDEO" && (input.aspectRatio === "16:9" || input.aspectRatio === "9:16")
      ? input.aspectRatio : aspectOf(input.imageSize) ?? (input.imageSize === "1536x1152" ? "4:3" : input.imageSize === "1152x1536" ? "3:4" : input.imageSize === "1024x1024" ? "1:1" : undefined),
    ...(entry.mode === "VIDEO" ? {
      resolution: input.resolution === "720p" || input.resolution === "1080p" ? input.resolution : undefined,
      generateAudio: input.generateAudio === true,
    } : {}),
    count: typeof input.numImages === "number" ? input.numImages : undefined,
    duration: typeof input.duration === "number" ? input.duration : undefined,
  };
}

/** The job a Cloud call may fetch: a BYOK asset's `job` is the desktop's, not the Cloud's. */
export const cloudJob = (asset?: { job?: string }) => (asset?.job !== undefined && !isByokJobId(asset.job) ? asset.job : undefined);

/** Whether Rerun / Reuse apply to an asset: Cloud mode, Cloud assets; BYOK mode, BYOK assets. */
export const canRerun = (byok: boolean, asset?: { job?: string; byok?: unknown }) =>
  byok ? asset?.byok !== undefined : cloudJob(asset) !== undefined;

/** Whether Upscale runs over media: always in Cloud mode; in BYOK mode on Apple, for images. */
export const canUpscale = (byok: boolean, apple: boolean, video: boolean) => !byok || (apple && !video);
