/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// File actions on the library, with the user told how they went: the
// mechanics live in @diffusionstudio/assets.

import { toast } from "somoto";
import { importFiles as importFilesInto, pickFiles, saveAssetAs as saveAs } from "@diffusionstudio/assets";
import { getActiveEntity } from "@diffusionstudio/runtime";
import { insertAsset } from "./insert-asset";
import { insertAssetsInNewScene } from "./new-scene";
import { forgetAssetMedia } from "./timeline/media";
import { forgetAssetPeaks } from "./timeline/peaks";
import { mimeTypeToExtension } from "@/utils/media";
import { projectMediaSource, tauriImportFor } from "@/projects/fs";
import { trackTauriOperation } from "@/projects/pending";

import type { Entity, World } from "koota";

import type { Asset, AssetLibrary, ImportResult } from "@diffusionstudio/assets";
import { importTauriClipboard, type ClipboardMedia } from "@/lib/clipboard";

export { droppedFiles, pickFiles } from "@diffusionstudio/assets";

/** Saves a copy of an asset's file where the user says; reports failure. */
export async function saveAssetAs(asset: Pick<Asset, "handle" | "mimeType" | "path">): Promise<void> {
  try {
    await saveAs(asset);
  } catch (error) {
    toast.error("Failed to save", { description: (error as Error).message });
  }
}

/** Links files into the library at `folder` and reports whatever was skipped or refused. */
export async function importFiles(
  library: AssetLibrary, files: ReadonlyArray<File>, folder: string, placeFinderAsset?: (asset: Asset) => void,
): Promise<Asset[]> {
  const importFile = tauriImportFor(library.fs);
  if (importFile) {
    if (!files.length) return [];
    try {
      return await trackTauriOperation(async () => {
        const assets: Asset[] = [];
        // The native import and its confirmation belong to one file at a time.
        for (const file of files) {
          try {
            assets.push(...await importFile(file, async (source, beforeRegister) =>
              reported(await library.import([source], {
                folder,
                name: file.name,
                beforeRegister: beforeRegister && ((asset) => {
                  beforeRegister();
                  placeFinderAsset?.(asset);
                }),
              }))));;
          } catch (error) {
            toast.error(`Could not import ${file.name}`, { description: String(error) });
          }
        }
        return assets;
      });
    } catch (error) {
      toast.error("Could not import files", { description: String(error) });
      return [];
    }
  }
  const report = await importFilesInto(library, files, folder);

  if (report.unnamed.length) {
    toast("Some files could not be imported", { description: "Only files on this computer can be added to the library." });
  }
  return reported(report);
}

/** What an import brought in, with whatever it refused reported. */
function reported(result: ImportResult): Asset[] {
  for (const { source, error } of result.failed) {
    toast.error(`Could not import ${source.split(/[\\/]/).pop()}`, { description: error.message });
  }
  return result.assets;
}

/**
 * Brings what the clipboard holds into the library at `folder`: copied files
 * are linked where they are, as a drop links them; a picture has no file of
 * its own, so it is written into the project.
 */
export async function importClipboard(library: AssetLibrary, media: ClipboardMedia, folder: string): Promise<Asset[]> {
  if (tauriImportFor(library.fs)) {
    if (media.tauriFiles) {
      try {
        return await trackTauriOperation(async () => {
          const assets: Asset[] = [];
          for (const result of await importTauriClipboard()) {
            if (!result || typeof result !== "object" || !("name" in result) || typeof result.name !== "string") {
              toast.error("Invalid native clipboard file");
              continue;
            }
            try {
              if ("error" in result && typeof result.error === "string") throw new Error(result.error);
              if (!("path" in result) || typeof result.path !== "string" || result.path.startsWith("/")) {
                throw new Error("Invalid native clipboard file");
              }
              const source = projectMediaSource("", result.path);
              // Use the committed file name if the original cannot be represented as a library name.
              // eslint-disable-next-line no-control-regex -- Control characters are invalid in library names.
              const name = /^[^/\\:\x00-\x1f\x7f]+$/.test(result.name) && ![".", ".."].includes(result.name)
                ? result.name : undefined;
              assets.push(...reported(await library.import([source], { folder, name })));
            } catch (error) {
              toast.error(`Could not import ${result.name}`, { description: String(error) });
            }
          }
          return assets;
        });
      } catch (error) {
        toast.error("Could not paste clipboard files", { description: String(error) });
        return [];
      }
    }
    return importFiles(library, media.images.map((image) =>
      new File([image], `Pasted image${mimeTypeToExtension(image.type)}`, { type: image.type })), folder);
  }
  const assets = media.paths.length ? reported(await library.import(media.paths, { folder })) : [];
  for (const image of media.images) {
    try {
      assets.push(await library.store(image, { folder, name: `Pasted image${mimeTypeToExtension(image.type)}` }));
    } catch (error) {
      toast.error("Could not paste the image", { description: (error as Error).message });
    }
  }
  return assets;
}

/**
 * Pastes what the clipboard holds onto the stage: into the library first,
 * then into `parent`, or the active scene (a scene of their own when there
 * is none), at the playhead.
 */
export async function pasteClipboardMedia(world: World, library: AssetLibrary, media: ClipboardMedia, parent?: Entity): Promise<void> {
  const assets = await importClipboard(library, media, "");
  if (!parent) return insertAssets(world, assets);
  for (const asset of assets) {
    if (!insertAsset(world, asset, { parent })) {
      toast("Nothing to insert into", { description: "Open a project first." });
      return;
    }
  }
}

/** Opens the file picker and imports what the user picks into `folder`. */
export async function pickAndImport(library: AssetLibrary, folder: string): Promise<Asset[]> {
  return importFiles(library, await pickFiles(), folder);
}

/**
 * Lets the user pick another file for `asset` and points it there; the JSX
 * keeps naming it by path. Returns the relinked asset, or null when the
 * picker was dismissed, the host cannot tell the file's path, or the relink
 * failed (reported).
 */
export async function replaceAssetSource(library: AssetLibrary, asset: Asset): Promise<Asset | null> {
  const [file] = await pickFiles({ multiple: false });
  if (!file) return null;
  try {
    const importFile = tauriImportFor(library.fs);
    const path = importFile ? null : library.fs.pathOf?.(file);
    const relinked = importFile
      ? await trackTauriOperation(() => importFile(file, (source) => library.relink(asset, source)))
      : path ? await library.relink(asset, path) : null;
    if (!relinked) return null;
    // The picture and the waveform the timeline is showing are of the file
    // it used to be.
    forgetAssetMedia(asset.id);
    forgetAssetPeaks(asset.id);
    return relinked;
  } catch (error) {
    toast.error("Failed to replace", { description: (error as Error).message });
    return null;
  }
}

/** Inserts `asset` at the playhead of the active scene; tells the user when there is nowhere to put it. */
export function insertAssetAtPlayhead(world: World, asset: Asset): void {
  insertAssets(world, [asset]);
}

/** Inserts each of `assets` at the playhead, all starting there. */
export function insertAssetsAtPlayhead(world: World, assets: ReadonlyArray<Asset>): void {
  insertAssets(world, assets);
}

/** Inserts each of `assets` at the start of the timeline, all starting there. */
export function insertAssetsAtStart(world: World, assets: ReadonlyArray<Asset>): void {
  insertAssets(world, assets, 0);
}

/**
 * Inserts `assets` into the active scene, all starting at `start` (the
 * playhead by default). With no scene active they get one of their own, as
 * when dropped on the empty stage, rather than landing loose at the root.
 */
function insertAssets(world: World, assets: ReadonlyArray<Asset>, start?: number): void {
  if (!assets.length) return;

  if (!getActiveEntity(world)) {
    if (!insertAssetsInNewScene(world, assets, { start })) {
      toast("Nothing to insert into", { description: "Open a project first." });
    }
    return;
  }

  for (const asset of assets) {
    if (!insertAsset(world, asset, { start })) {
      toast("Nothing to insert into", { description: "Open a project first." });
      return;
    }
  }
}
