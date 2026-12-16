/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { appleCan, cancelableAppleTool } from "@/lib/apple-ai";
import { isTauriDesktop } from "@/lib/tauri-desktop";
import { useWorld } from "@diffusionstudio/koota-solid";
import { Library } from "@diffusionstudio/runtime";
import { byokFindModel } from "@diffusionstudio/dapi";
import { toast } from "somoto";
import { byokOnly } from "@/lib/byok-mode";
import { byokEnabled, describeByokError } from "@/lib/byok";
import { generate } from "@/engine/generate";
import { AUDIO_SIZE } from "@/engine/insert-asset";
import { useProject } from "@/context/project";
import type { ByokRun, GenerationOutput } from "@/engine/generate";
import { inputToConfig, byokProviderOf } from "./byok-models";
import { ASPECT_RATIO_DIMENSIONS } from "./config";
import { outputOf, toRequest } from "./requests";

import type { Asset, AssetLibrary } from "@diffusionstudio/assets";
import type { GenerateRequest } from "@diffusionstudio/api-contract";
import type { ByokImage, ByokInput } from "@diffusionstudio/dapi";
import type { GenerationConfig } from "./types";

/** The bytes of library images, as a BYOK request carries them (with the library path they came from). */
export const readByokImages = (library: AssetLibrary, assets: Asset[]): Promise<ByokImage[]> =>
  Promise.all(assets.map(async (asset) => ({
    bytes: new Uint8Array(await (await library.file(asset)).arrayBuffer()),
    mediaType: asset.mimeType,
    src: asset.path,
  })));

/**
 * Generating onto the canvas: from the prompt box's settings (`generate`), or
 * again from a past job's request (`rerun`), which is resubmitted as it was —
 * same model, settings and inputs, a new take.
 */
export function useGenerate() {
  const world = useWorld();
  const project = useProject();

  const run = (config: GenerationConfig): Promise<void> => {
    const library = world.get(Library);
    const output = outputOf(config);
    if (!library || !output) return Promise.resolve();
    return generate(world, output, () => toRequest(library, config));
  };

  const rerun = (request: GenerateRequest): Promise<void> => {
    const output = outputOf(request);
    return output ? generate(world, output, request) : Promise.resolve();
  };

  /** A BYOK generation: onto the canvas like the Cloud's, run by the desktop. */
  const runByok = (output: GenerationOutput, byok: ByokRun): Promise<void> => generate(world, output, byok);

  /** A BYOK asset's request again: images are read from the library by the paths it kept, and say so when one is gone. */
  const rerunByok = async (input: ByokInput): Promise<void> => {
    const library = world.get(Library);
    const provider = byokProviderOf(input.model);
    const model = provider && byokFindModel(provider, input.model);
    const dir = project.dir();
    if (!library || !provider || !model || !dir || !byokOnly()) return;
    const local = provider === "apple" && isTauriDesktop();
    if (local ? !appleCan(model.capability === "image-upscale" ? "upscale" : "speech") : !byokEnabled().includes(provider)) {
      toast("Provider is off", { description: "Enable it in Settings > AI Providers to rerun this." });
      return;
    }
    const next: Record<string, unknown> = { ...input };
    delete next.images;
    if ("images" in model.input) {
      const assets = (input.images ?? []).map((src) => library.get(src));
      if (!assets.length || assets.some((asset) => !asset)) {
        toast("Can't rerun this", { description: "Its source image is no longer in this project's library." });
        return;
      }
      next.images = await readByokImages(library, assets as Asset[]);
    }
    const config = inputToConfig(input);
    const output: GenerationOutput = config
      ? outputOf(config)!
      : model.capability === "image-upscale"
        ? { kind: "image", count: 1, size: ASPECT_RATIO_DIMENSIONS["16:9"]!, title: "Upscale failed" }
        : { kind: "audio", count: 1, size: { ...AUDIO_SIZE }, title: `${model.displayName} failed` };
    const run = (signal: AbortSignal) => generate(world, output, {
      provider,
      input: next,
      projectDir: dir,
      signal,
      onUpdate: () => {},
      onError: (text, code) => void toast.error(describeByokError(code, text, provider).text),
    });
    return local ? cancelableAppleTool("Processing with Apple AI", run) : run(new AbortController().signal);
  };

  return { generate: run, rerun, runByok, rerunByok };
}
