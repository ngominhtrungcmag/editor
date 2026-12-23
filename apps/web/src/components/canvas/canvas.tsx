/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createComputed, createEffect, on, onCleanup } from "solid-js";
import { useWorld } from "@orbital/koota-solid";
import { findSceneAt, screenToWorld, worldToLocal, Active, Library, Root, Scene, Source } from "@orbital/runtime";
import { CameraController, EngineCanvas, nodesAt, panBy } from "@/engine";
import { useLayout } from "@/context/layout";
import { insertAsset } from "@/engine/insert-asset";
import { bindFinderStage, isLegacyDesktop } from "@/lib/desktop";
import { droppedFiles, importFiles } from "@/engine/asset-actions";
import { Toolbar } from "./toolbar";
import { CanvasCommands, NodeContextMenu } from "@/components/commands";
import { DesktopAppBanner } from "./desktop-app-banner";
import { toast } from "somoto"
import { SceneInitOverlay } from "./scene-init-overlay";
import { InlineTextEditor } from "./inline-text-editor";
import { ASSET_DRAG_TYPE } from "@/components/sidebar-left/folder-item";
import { ContextualSelectionBar } from "./contextual-selection-bar";

import type { Asset } from "@orbital/assets";

export function Canvas() {
  const world = useWorld();
  const { uiVisible } = useLayout();
  let container!: HTMLDivElement;

  let sceneRevision = 0;
  if (isLegacyDesktop() && window.desktop?.platform === "darwin") {
    const changed = () => sceneRevision++;
    const subscriptions = [
      world.onQueryAdd([Active], changed), world.onQueryRemove([Active], changed),
      world.onQueryAdd([Scene], changed), world.onQueryRemove([Scene], changed),
    ];
    onCleanup(() => {
      changed();
      for (const dispose of subscriptions) dispose();
    });
  }

  /**
   * Showing or hiding the panels moves the canvas's corner across the
   * screen; the camera moves back by as much, so what is drawn stays where it
   * was. The computed runs before Solid applies the toggle to the DOM, so it
   * reads where the canvas was; the effect runs after, and reads where it is
   * now. The grid snaps rather than animates, so the new place is final.
   */
  // The first layout toggle can run before the deferred measurement has been
  // established. Keep the camera adjustment optional in that case so hiding
  // the editor chrome cannot throw and take down the renderer.
  let before: DOMRect | undefined;
  createComputed(on(uiVisible, () => (before = container.getBoundingClientRect()), { defer: true }));
  createEffect(on(uiVisible, () => {
    const after = container.getBoundingClientRect();
    if (!before) return;
    const dx = after.left - before.left;
    const dy = after.top - before.top;
    if (dx || dy) panBy(world, dx, dy);
  }, { defer: true }));

  /**
   * Drops onto the canvas: library assets (dragged from the panel) land where
   * they were dropped, in the scene under the pointer; external files are
   * imported into the library first, then land the same way.
   *
   * With no scene under the pointer they land loose on the stage, like an
   * element drawn there (see `@/engine/draw-tool`): the drop says where, so the active
   * scene — which is somewhere else entirely — is not the answer.
   */
  const handleDropEvent = async (event: DragEvent) => {
    event.preventDefault();
    event.stopPropagation();

    const library = world.get(Library);
    if (!library) return;

    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const worldPt = screenToWorld(world, event.clientX - rect.left, event.clientY - rect.top);
    const scene = findSceneAt(world, worldPt.x, worldPt.y);
    const parent = scene ?? world.get(Root)!;
    const localPt = scene ? worldToLocal(world, scene, worldPt.x, worldPt.y) : worldPt;

    const place = (asset: Asset) => {
      const size = 'width' in asset && 'height' in asset ? { width: asset.width, height: asset.height } : { width: 500, height: 150 };
      const placed = insertAsset(world, asset, {
        parent,
        x: localPt.x - size.width / 2,
        y: localPt.y - size.height / 2,
      });
      return placed;
    };
    const placeWithFeedback = (asset: Asset) => {
      if (!place(asset)) toast("Nothing to insert into", { description: "Open a project first." });
    };

    const assetIds = event.dataTransfer?.getData(ASSET_DRAG_TYPE)?.split(',').filter(Boolean) ?? [];
    for (const id of assetIds) {
      const asset = library.get(id);
      if (asset) placeWithFeedback(asset);
    }

    const files = droppedFiles(event);
    if (files.length) {
      const revision = sceneRevision;
      const root = world.get(Root);
      const finder = bindFinderStage(event, () => () => revision === sceneRevision
        && world.get(Root) === root && world.get(Library) === library && !!parent?.get(Source)?.value
        && findSceneAt(world, worldPt.x, worldPt.y) === scene);
      if (finder) {
        await importFiles(library, files, '', (asset) => {
          if (!place(asset)) throw new Error("The Finder drop stage is unavailable.");
        });
      } else {
        for (const asset of await importFiles(library, files, '')) placeWithFeedback(asset);
      }
    }
  }

  const handleDragOver = (event: DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div ref={container} class="relative size-full bg-background">
      <div
        class="absolute inset-0"
        data-finder-stage
        on:drop={handleDropEvent}
        on:dragover={handleDragOver}
      >
        <Toolbar />
        <ContextualSelectionBar />
        <CanvasCommands />
        <DesktopAppBanner />
        <NodeContextMenu class="size-full" pick={(event) => nodesAt(world, event)}>
          <EngineCanvas />
          <SceneInitOverlay sceneRevision={() => sceneRevision} />
        </NodeContextMenu>
        <CameraController />
      </div>
      <InlineTextEditor />
    </div>
  );
}
