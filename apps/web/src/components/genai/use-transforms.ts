/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Upscaling, taking a background out: tools run over the
// media the selected nodes show on top. The result is laid over that paint,
// which is hidden rather than removed (see `transform`).

import { useWorld } from "@diffusionstudio/koota-solid";
import { Generating, PaintType } from "@diffusionstudio/runtime";
import { toast } from "somoto";
import { appleCan, appleUpscaleFactor } from "@/lib/apple-ai";
import { isTauriDesktop } from "@/lib/tauri-desktop";
import { byokOnly } from "@/lib/byok-mode";
import { removeBackgroundLocally, transform, upscaleLocally } from "@/engine/generate";
import { useProject } from "@/context/project";
import { canUpscale } from "./byok-models";
import { useMediaSelection } from "./selection";
import { chargeOf } from "./use-estimate";

import type { AssetRef, GenerateRequestInput } from "@diffusionstudio/api-contract";
import type { NodeMedia } from "@/engine/generate";
import type { SelectedMedia } from "./selection";
import type { TransformType } from "./types";

interface Tool {
  /** What a failure is reported under. */
  title: string;
  /** Whether the tool can be run over media of `type`. */
  takes(type: NodeMedia["type"]): boolean;
  /** The request over `input`, an upload of media of `type`. */
  request(type: NodeMedia["type"], input: AssetRef): GenerateRequestInput;
  /** What running it over `media` costs, in credits; undefined while that isn't known. */
  price(media: SelectedMedia): number | undefined;
}

const TOOLS: Record<TransformType, Tool> = {
  upscale: {
    title: "Upscale failed",
    takes: (type) => canUpscale(byokOnly(), appleCan("upscale"), type === PaintType.VIDEO),
    request: (type, input) =>
      type === PaintType.VIDEO ? { model: "bytedance-upscaler", video: input } : { model: "seedvr-2", image: input },
    price: ({ type, asset }) =>
      type === PaintType.VIDEO
        ? asset?.type === "VIDEO" ? chargeOf("bytedance-upscaler", asset.duration) : undefined
        : chargeOf("seedvr-2"),
  },
  removeBackground: {
    title: "Background removal failed",
    takes: (type) => type === PaintType.IMAGE,
    request: (_type, image) => ({ model: "bria-rmbg-2.0", image }),
    price: () => chargeOf("bria-rmbg-2.0"),
  },
};

export function useTransforms() {
  const world = useWorld();
  const { media } = useMediaSelection();
  const project = useProject();

  /** The selected media `type` is run over: what it applies to and is not generating already. */
  const targets = (type: TransformType) =>
    (byokOnly() && !appleCan(type) ? [] : media()).filter((entry) => TOOLS[type].takes(entry.type) && !entry.node.has(Generating));

  /** Runs `type` over every selected node it applies to that is not generating already. */
  const run = (type: TransformType): void => {
    const tool = TOOLS[type];
    const dir = project.dir();
    const factor = appleUpscaleFactor();
    // BYOK mode runs on this Mac; the library of the project open now receives the result.
    const local = !byokOnly() ? undefined : type === "removeBackground" ? removeBackgroundLocally : dir && factor ? upscaleLocally(dir, factor) : null;
    if (local === null) return void toast(tool.title, { description: "The project is being moved or this Mac reports no upscale factor." });
    const selected = targets(type);
    const apply = (entry: SelectedMedia) => transform(world, entry, tool.title, (input) => tool.request(entry.type, input), local);
    if (local && isTauriDesktop()) {
      void (async () => {
        for (const entry of selected) {
          if (!world.isInitialized || project.dir() !== dir) break;
          await apply(entry);
        }
      })();
    } else {
      selected.forEach((entry) => void apply(entry));
    }
  };

  /** What `run(type)` costs, in credits, a job per node; undefined while any of it isn't known. */
  const price = (type: TransformType): number | undefined => {
    const prices = targets(type).map((entry) => TOOLS[type].price(entry));
    if (!prices.length || prices.some((credits) => credits === undefined)) return undefined;
    return prices.reduce<number>((sum, credits) => sum + credits!, 0);
  };

  return { targets, run, price };
}
