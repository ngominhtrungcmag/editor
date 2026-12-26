import { describe, expect, it } from "vitest";

import { importBlenderAsset, importedBlenderAssetPath } from "./blender-import";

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
    expect(importedBlenderAssetPath(null)).toBeNull();
  });

  it("registers the copied render in the matching asset folder", async () => {
    const asset = { path: "blender/launch.mov" };
    const library = {
      import: async (sources: string[], options: { folder: string }) => {
        expect(sources).toEqual(["assets/blender/launch.mov"]);
        expect(options).toEqual({ folder: "blender" });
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
});
