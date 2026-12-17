declare const ORBITAL_TAURI2_CUTOVER: boolean;
declare const ORBITAL_TAURI2_SMOKE: boolean;

export const cutover = typeof ORBITAL_TAURI2_CUTOVER === "boolean" && ORBITAL_TAURI2_CUTOVER;
export const productName = cutover ? "Diffusion Studio" : "Orbital Studio Tauri 2";
export const bundleId = typeof ORBITAL_TAURI2_SMOKE === "boolean" && ORBITAL_TAURI2_SMOKE
  ? "studio.diffusion.orbital.tauri2.smoke"
  : cutover ? "studio.diffusion.editor" : "studio.diffusion.orbital.tauri2";
export const cliNames = cutover ? ["diffusion", "dapi"] : ["diffusion-tauri2", "dapi-tauri2"];
