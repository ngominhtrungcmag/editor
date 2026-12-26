import type { Asset, AssetLibrary } from "@orbital/assets";

export function importedBlenderAssetPath(output: unknown): string | null {
  if (!output || typeof output !== "object") return null;
  const response = (output as { output?: unknown }).output ?? output;
  if (!response || typeof response !== "object") return null;
  const data = (response as { data?: unknown }).data;
  if (!data || typeof data !== "object") return null;
  const src = (data as { src?: unknown }).src;
  if (typeof src !== "string" || !src.trim() || src.startsWith("/") || src.includes("\\") || src.split("/").some((part) => part === "..")) return null;
  return src;
}

/** Registers the CLI-copied render and returns the asset that can be placed. */
export async function importBlenderAsset(library: AssetLibrary, src: string): Promise<Asset> {
  if (!importedBlenderAssetPath({ data: { src } })) throw new Error(`Unsafe Blender asset path: ${src}`);

  const folder = src.includes("/") ? src.slice(0, src.lastIndexOf("/")) : "";
  const imported = await library.import([`assets/${src}`], { folder });
  if (imported.failed.length) throw imported.failed[0]!.error;
  const asset = imported.assets[0];
  if (!asset) throw new Error(`Could not register Blender asset ${src}.`);
  return asset;
}
