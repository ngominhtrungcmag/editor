import {
  AssetId, Computed, Geometry, Library, Loop, Paint, PaintType, Selected, Source, Trim,
  findGeometryAssetSource, getSelection, getTimelineOrigin, secondsToWorldFrames,
} from "@orbital/runtime";

import { getDocumentEditor } from "@/engine/editor";
import { editTime } from "@/engine/timing";

import type { Asset, AssetLibrary, VideoAsset } from "@orbital/assets";
import type { Entity, World } from "koota";

export function importedBlenderAssetPath(output: unknown): string | null {
  if (!output || typeof output !== "object") return null;
  const response = (output as { output?: unknown }).output ?? output;
  if (!response || typeof response !== "object") return null;
  const data = (response as { data?: unknown }).data;
  if (!data || typeof data !== "object") return null;
  const src = (data as { src?: unknown }).src;
  if (typeof src !== "string" || !src.trim() || /[:\\]/.test(src) || src.includes("\0")) return null;
  if (src.split("/").some((part) => !part || part === "." || part === "..")) return null;
  return src;
}

/** Registers the CLI-copied render and returns the asset that can be placed. */
export async function importBlenderAsset(library: AssetLibrary, src: string): Promise<Asset> {
  if (!importedBlenderAssetPath({ data: { src } })) throw new Error(`Unsafe Blender asset path: ${src}`);

  const folder = src.includes("/") ? src.slice(0, src.lastIndexOf("/")) : "";
  const imported = await library.import([`assets/${src}`], { folder, keepSourceIdentity: true });
  if (imported.failed.length) throw imported.failed[0]!.error;
  const asset = imported.assets[0];
  if (!asset) throw new Error(`Could not register Blender asset ${src}.`);
  if (asset.source !== `assets/${src}`) {
    throw new Error(`This render has identical media registered at ${asset.path}. The new file was copied but could not be registered separately.`);
  }
  return asset;
}

/** Match the original project file, since a library asset can be renamed or moved. */
function isFilmRender(asset: Asset | undefined, sources: ReadonlySet<string>): asset is VideoAsset {
  return asset?.type === "VIDEO" && !asset.transient && sources.has(asset.source);
}

function filmSources(importedAssets: readonly string[] | undefined): ReadonlySet<string> {
  return new Set(importedAssets?.map((src) => `assets/${src}`));
}

/** Elements rendered more than once share an authored JSX address. */
function sharedSourceStamps(world: World): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const entity of world.query(Source)) {
    const stamp = entity.get(Source)?.value;
    if (!stamp) continue;
    if (seen.has(stamp)) shared.add(stamp);
    seen.add(stamp);
  }
  return shared;
}

function isIndividuallyEditable(entity: Entity, shared: ReadonlySet<string>): boolean {
  const stamp = entity.get(Source)?.value;
  return !!stamp && !shared.has(stamp) && !entity.has(Loop);
}

/** Selectable timeline clips backed by a render recorded for this film. */
function selectedFilmSource(
  world: World, library: AssetLibrary, clip: Entity, sources: ReadonlySet<string>, shared: ReadonlySet<string>,
): Entity | null {
  if (!clip.isAlive() || !clip.has(Selected) || !clip.has(Geometry) || !isIndividuallyEditable(clip, shared)) return null;
  const source = findGeometryAssetSource(world, clip);
  if (!source || source.get(Paint)?.value !== PaintType.VIDEO || !isIndividuallyEditable(source, shared)) return null;
  return isFilmRender(library.get(source.get(AssetId)?.value ?? ""), sources) ? source : null;
}

/** Only the user's selected clips with verifiable film provenance, never a filename guess. */
export function getSelectedBlenderClips(
  world: World,
  library: AssetLibrary,
  importedAssets: readonly string[] | undefined,
  selection?: readonly Entity[],
): Entity[] {
  if (world.get(Library) !== library || !importedAssets?.length) return [];
  const sources = filmSources(importedAssets);
  const candidates = selection ?? getSelection(world);
  if (!candidates.length) return [];
  const shared = sharedSourceStamps(world);
  return candidates.filter((clip) => selectedFilmSource(world, library, clip, sources, shared) !== null);
}

/**
 * Updates only the captured selection, through the normal document editor. Validate every
 * target before writing so a short render or a changed selection leaves the timeline intact.
 */
export function replaceBlenderClips(
  world: World,
  library: AssetLibrary,
  clips: readonly Entity[],
  asset: Asset,
  importedAssets: readonly string[] | undefined,
): number {
  if (world.get(Library) !== library) throw new Error("The project changed while importing the render.");
  const sources = filmSources(importedAssets);
  if (!isFilmRender(asset, sources) || library.get(asset.path) !== asset || !Number.isFinite(asset.duration) || asset.duration <= 0) {
    throw new Error("The replacement is not a registered final render of this Blender film.");
  }

  const selection = new Set(getSelection(world));
  const shared = sharedSourceStamps(world);
  const duration = secondsToWorldFrames(world, asset.duration);
  const changes: { clip: Entity; source: Entity; end?: number }[] = [];
  for (const clip of new Set(clips)) {
    const source = selection.has(clip) ? selectedFilmSource(world, library, clip, sources, shared) : null;
    if (!source) throw new Error("Select timeline clips from this Blender film before replacing them.");
    if (source.get(AssetId)?.value === asset.id) continue;

    const timing = clip.get(Computed);
    if (!timing || timing.end <= timing.start || timing.playbackRate <= 0) {
      throw new Error("The selected clip’s timing is not supported for render replacement.");
    }
    const trim = clip.get(Trim);
    const out = Math.max(trim?.start ?? 0, Math.min(trim?.end ?? Infinity, duration));
    const end = Math.round(timing.origin + out / timing.playbackRate);
    if (end < timing.end) throw new Error("The new render is too short to preserve the selected clip’s timing and trim.");

    // When the old file’s duration was limiting the clip, a longer render would
    // otherwise extend it. Pin the existing tail in the clip’s parent timeline.
    changes.push({ clip, source, end: end > timing.end ? timing.end - Math.round(getTimelineOrigin(clip)) : undefined });
  }

  const editor = getDocumentEditor(world);
  for (const { clip, source, end } of changes) {
    if (end !== undefined) editTime(world, clip, "end", end);
    editor.editProperty(source, "src", asset.path);
  }
  return changes.length;
}
