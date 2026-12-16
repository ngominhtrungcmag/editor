/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { getActiveEntity, Library, Root } from "@diffusionstudio/runtime";
import { importFiles } from "@/engine/asset-actions";
import { AUDIO_SIZE, insertAsset } from "@/engine/insert-asset";
import { createScene, DEFAULT_SCENE_FORMAT, hasSize, sizeOf } from "@/engine/new-scene";
import { bindFinderStage } from "@/lib/tauri-desktop";

import type { AssetLibrary } from "@diffusionstudio/assets";
import type { World } from "koota";
import type { NewSceneOptions } from "@/engine/new-scene";

export function importFinderScene(
  event: DragEvent, world: World, library: AssetLibrary, files: readonly File[],
  sceneRevision: () => number, overlayIsCurrent: () => boolean, options: NewSceneOptions,
) {
  const root = world.get(Root);
  let revision = sceneRevision();
  let scene: ReturnType<typeof createScene> = null;
  // The canvas stays mounted when the placeholder becomes the first scene.
  if (!bindFinderStage(event, () => () => sceneRevision() === revision
    && world.get(Root) === root && world.get(Library) === library
    && (scene ? scene.isAlive() && getActiveEntity(world) === scene : overlayIsCurrent()))) return;

  let format = options.format ?? DEFAULT_SCENE_FORMAT;
  return importFiles(library, files, '', (asset) => {
    const size = hasSize(asset) ? sizeOf(asset) : AUDIO_SIZE;
    if (!scene) {
      if (hasSize(asset)) format = size;
      scene = createScene(world, format, options);
      revision = sceneRevision();
    }
    if (!scene || !insertAsset(world, asset, {
      parent: scene,
      x: (format.width - size.width) / 2,
      y: (format.height - size.height) / 2,
    })) throw new Error("The Finder drop stage is unavailable.");
  });
}
