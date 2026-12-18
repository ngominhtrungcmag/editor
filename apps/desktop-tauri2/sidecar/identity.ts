declare const ORBITAL_TAURI2_CUTOVER: boolean;
declare const ORBITAL_TAURI2_SMOKE: boolean;

export const cutover = typeof ORBITAL_TAURI2_CUTOVER === "boolean" && ORBITAL_TAURI2_CUTOVER;
export const smoke = typeof ORBITAL_TAURI2_SMOKE === "boolean" && ORBITAL_TAURI2_SMOKE;
export const productName = cutover ? "Diffusion Studio" : smoke ? "Orbital Studio Tauri 2 Smoke" : "Orbital Studio Tauri 2";
export const bundleId = smoke ? "studio.orbital.editor.smoke" : cutover ? "studio.diffusion.editor" : "studio.orbital.editor";
export const cliNames = cutover ? ["diffusion", "dapi"] : smoke ? ["orbital-smoke"] : ["orbital"];
