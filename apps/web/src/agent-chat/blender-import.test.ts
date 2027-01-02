import { SOURCE_ATTR } from "@orbital/jsx";
import { createRuntimeDocument } from "@orbital/reconciler";
import { AssetId, Computed, Library, createRuntimeWorld } from "@orbital/runtime";
import { describe, expect, it, vi } from "vitest";

import { getDocumentEditor } from "@/engine/editor";
import { getSelectedBlenderClips, importBlenderAsset, importedBlenderAssetPath, replaceBlenderClips } from "./blender-import";

import type { AssetLibrary, VideoAsset } from "@orbital/assets";
import type { Entity } from "koota";

// The runtime constructs an identity matrix at import time.
vi.hoisted(() => {
  vi.stubGlobal("DOMMatrix", class {});
  vi.stubGlobal("Element", class {});
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("HTMLCanvasElement", class {});
});

describe("imported Blender output", () => {
  it("extracts the asset path from the desktop IPC response", () => {
    expect(importedBlenderAssetPath({
      action: "import",
      output: {
        schemaVersion: 1,
        command: "blender import",
        ok: true,
        data: { action: "import", src: "blender/launch.mov" },
      },
    })).toBe("blender/launch.mov");
  });

  it("rejects an incomplete or unsafe import response", () => {
    expect(importedBlenderAssetPath({ data: { src: "" } })).toBeNull();
    expect(importedBlenderAssetPath({ data: { src: "../outside.mov" } })).toBeNull();
    expect(importedBlenderAssetPath({ data: { src: "..\\\\outside.mov" } })).toBeNull();
    expect(importedBlenderAssetPath({ data: { src: "C:/outside.mov" } })).toBeNull();
    expect(importedBlenderAssetPath(null)).toBeNull();
  });

  it("registers the copied render in the matching asset folder", async () => {
    const asset = { path: "blender/launch.mov", source: "assets/blender/launch.mov" };
    const library = {
      import: async (sources: string[], options: { folder: string }) => {
        expect(sources).toEqual(["assets/blender/launch.mov"]);
        expect(options).toEqual({ folder: "blender", keepSourceIdentity: true });
        return { assets: [asset], failed: [] };
      },
    };

    await expect(importBlenderAsset(library as never, "blender/launch.mov")).resolves.toBe(asset);
  });

  it("surfaces registration failures instead of returning a partial asset", async () => {
    const library = {
      import: async () => ({ assets: [], failed: [{ source: "assets/blender/launch.mov", error: new Error("probe failed") }] }),
    };

    await expect(importBlenderAsset(library as never, "blender/launch.mov")).rejects.toThrow("probe failed");
  });

  it("detects when the library returns an identical asset from another source", async () => {
    const asset = { path: "blender/other-film.mov", source: "assets/blender/other-film.mov" };
    const library = { import: async () => ({ assets: [asset], failed: [] }) };
    await expect(importBlenderAsset(library as never, "blender/launch.mov")).rejects.toThrow("identical media");
  });
});

const importedAssets = ["blender/launch.mov", "blender/launch-v2.mov"];

function video(id: string, source: string, duration: number, path = source): VideoAsset {
  return {
    id, source: `assets/${source}`, path, duration, type: "VIDEO", mimeType: "video/quicktime",
    createdAt: "", width: 1920, height: 1080, frameRate: 30, bitRate: 100,
    handle: {
      getFile: async () => new File([], "render.mov"),
      getOriginal: async () => new File([], "render.mov"),
    },
  };
}

function range(entity: Entity) {
  const timing = entity.get(Computed)!;
  return { start: timing.start, end: timing.end, origin: timing.origin };
}

function timelineFixture(duration = 10) {
  const old = video("old", importedAssets[0]!, 6, "Reorganized/Launch.mov");
  const next = video("next", importedAssets[1]!, duration);
  const other = video("other", "blender/other-film.mov", 7, "blender/launch.mov");
  const library = {
    get: (key: string) => [old, next, other].find((asset) => asset.id === key || asset.path === key),
  } as unknown as AssetLibrary;
  const world = createRuntimeWorld("blender-timeline");
  world.set(Library, library);
  const doc = createRuntimeDocument(world);
  const scene = doc.createElement("Scene");
  doc.insertNode(doc.stage, scene);

  const add = (stamp: string, asset: VideoAsset, props: Record<string, unknown> = {}, withPaint = false) => {
    const clip = doc.createElement(withPaint ? "Rect" : "Video");
    doc.setProperty(clip, SOURCE_ATTR, stamp);
    for (const [name, value] of Object.entries(props)) doc.setProperty(clip, name, value);
    const source = withPaint ? doc.createElement("VideoPaint") : clip;
    if (withPaint) {
      doc.setProperty(source, SOURCE_ATTR, `${stamp}-paint`);
      doc.insertNode(clip, source);
    }
    doc.setProperty(source, "src", asset.path);
    doc.insertNode(scene, clip);
    return { clip, source };
  };
  return { old, next, other, library, world, doc, add };
}

describe("Blender timeline sync", () => {
  it("rebinds only the selected film clips, preserves their source trim and styling, and pins an implied clip end", () => {
    const { old, next, other, library, world, doc, add } = timelineFixture();
    try {
      const first = add("first", old, { start: 2, sourceIn: 1, sourceOut: 4, playbackRate: 2, opacity: 0.5 }, true);
      const second = add("second", old, { start: 7 });
      const unselected = add("unselected", old);
      const unrelated = add("unrelated", other);
      const editor = getDocumentEditor(world);
      editor.select([first.clip.entity, second.clip.entity, unrelated.clip.entity]);
      const effect = doc.createElement("Effect");
      doc.insertNode(first.clip, effect);
      const firstProps = { ...first.clip.props };
      const trimmedRange = range(first.clip.entity);
      const naturalRange = range(second.clip.entity);
      const selected = getSelectedBlenderClips(world, library, importedAssets);
      expect(selected).toEqual(expect.arrayContaining([first.clip.entity, second.clip.entity]));
      expect(selected).toHaveLength(2);

      const reported = vi.fn();
      editor.onEdit(reported);
      expect(replaceBlenderClips(world, library, selected, next, importedAssets)).toBe(2);
      expect(first.source.props.src).toBe(next.path);
      expect(first.source.entity.get(AssetId)?.value).toBe(next.id);
      expect(first.clip.props).toEqual(firstProps);
      expect(first.clip.children).toContain(effect);
      expect(range(first.clip.entity)).toEqual(trimmedRange);
      expect(second.source.props.src).toBe(next.path);
      expect(second.clip.props.end).toBe(13);
      expect(range(second.clip.entity)).toEqual(naturalRange);
      expect(unselected.source.props.src).toBe(old.path);
      expect(unrelated.source.props.src).toBe(other.path);
      expect(reported).toHaveBeenCalledWith(expect.objectContaining({ source: "first-paint", name: "src", value: next.path, previous: old.path }));
      expect(replaceBlenderClips(world, library, selected, next, importedAssets)).toBe(0);
    } finally {
      world.destroy();
    }
  });

  it("does not partially replace a selection when the new render cannot cover every clip", () => {
    const { old, next, library, world, add } = timelineFixture(3);
    try {
      const trimmed = add("trimmed", old, { end: 2 });
      const full = add("full", old, { start: 5 });
      const selection = [trimmed.clip.entity, full.clip.entity];
      getDocumentEditor(world).select(selection);
      expect(() => replaceBlenderClips(world, library, selection, next, importedAssets)).toThrow("too short");
      expect(trimmed.source.props.src).toBe(old.path);
      expect(full.source.props.src).toBe(old.path);
      expect(full.clip.props.end).toBeUndefined();
    } finally {
      world.destroy();
    }
  });

  it("rejects unknown provenance, clips with shared source addresses, and a changed selection", () => {
    const { old, next, other, library, world, add } = timelineFixture();
    try {
      const tracked = add("tracked", old).clip.entity;
      const repeated = add("shared", old).clip.entity;
      add("shared", old);
      const untracked = add("untracked", other).clip.entity;
      const editor = getDocumentEditor(world);
      editor.select([tracked, repeated, untracked]);
      expect(getSelectedBlenderClips(world, library, undefined)).toEqual([]);
      expect(getSelectedBlenderClips(world, library, importedAssets)).toEqual([tracked]);
      expect(() => replaceBlenderClips(world, library, [untracked], next, importedAssets)).toThrow("Select timeline clips");
      expect(() => replaceBlenderClips(world, library, [tracked], other, importedAssets)).toThrow("not a registered final render");
      editor.select(untracked);
      expect(() => replaceBlenderClips(world, library, [tracked], next, importedAssets)).toThrow("Select timeline clips");
      expect(tracked.get(AssetId)?.value).toBe(old.id);
    } finally {
      world.destroy();
    }
  });
});
