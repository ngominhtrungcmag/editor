/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Takes the editor to a defect. Only the canvas and timeline move: the editor's
// own select/activate would write `selected` and `active` into the source, and
// any source change makes the production's approvals stale.

import { Playback, Selected, Workarea, getParentNode, isScene, setActive, setPlayhead, store } from "@orbital/runtime";
import { requireScene } from "@/dapi/lib/scene";
import { resolveNode } from "@/dapi/lib/nodes";

import type { Entity, World } from "koota";
import type { Place } from "./model";

/** Returns the node ids that could not be selected; throws when there is no place to go. */
export function revealInEditor(world: World, place: Place): string[] {
  const nodes: Entity[] = [];
  const missing: string[] = [];
  for (const id of place.nodes) {
    try {
      nodes.push(resolveNode(world, id));
    } catch {
      missing.push(id);
    }
  }
  let scene: Entity | null | undefined = place.scene === null ? nodes[0] : requireScene(world, place.scene, "show");
  while (scene && !isScene(scene)) scene = getParentNode(scene);
  if (!scene) throw new Error("The defect's node is no longer in the project.");

  setActive(world, scene);
  for (const entity of [...world.query(Selected)]) entity.remove(Selected);
  for (const entity of nodes) entity.add(Selected);
  if (place.frame !== null) {
    store(world, Playback).playing[scene.id()] = false;
    setPlayhead(world, scene, (scene.get(Workarea)?.start ?? 0) + place.frame);
  }
  return missing;
}
