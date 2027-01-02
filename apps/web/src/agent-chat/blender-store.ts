/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the Blender tab knows, kept outside the component: the tab unmounts on
// every switch to Assets or Chat, and a setup or a render goes on without it.

import { createSignal } from "solid-js";

import { MAIN_CHANNELS, type BlenderCheck, type BlenderFilm, type BlenderQuality, type BlenderRenderMode } from "@desktop-host/main-channels";
import { store } from "@/init";
import { mainBridge } from "@/lib/ipc";
import { createStoredSignal } from "@/lib/store";

export const [skillDir, setSkillDir] = createStoredSignal(store.define("blender.skillDir", ""));
export const [renderMode, setRenderMode] = createStoredSignal(store.define<BlenderRenderMode>("blender.renderMode", "auto", (mode) =>
  mode === "low-load" || mode === "cpu" ? mode : "auto"));
/** Film folders opened from outside a project, by project id. */
export const [openedFilms, setOpenedFilms] = createStoredSignal(store.define<Record<string, string[]>>("blender.openedFilms", {}));
/** The chat each film was last discussed in, by film folder. */
export const [filmChats, setFilmChats] = createStoredSignal(store.define<Record<string, string>>("blender.filmChats", {}));

/** The film open in the tab, by project id. */
export const [openFilm, setOpenFilm] = createSignal<Record<string, string | null>>({});
/** Films showing their conversation with the agent instead of the shot, by film folder. */
export const [agentOpen, setAgentOpen] = createSignal<Record<string, boolean>>({});

export type SetupStep = "skill" | "packages" | "check";
export const [check, setCheck] = createSignal<BlenderCheck | null>(null);
export const [setupStep, setSetupStep] = createSignal<SetupStep | null>(null);
export const [setupError, setSetupError] = createSignal<{ step: SetupStep; message: string } | null>(null);

/** Runs setup from `from` to the end; each step skips what is already there. */
export async function runSetup(from: SetupStep): Promise<void> {
  if (setupStep()) return;
  setSetupError(null);
  let step = from;
  try {
    for (const next of ["skill", "packages"] as const) {
      if (step !== next) continue;
      setSetupStep(next);
      const result = await mainBridge.call(MAIN_CHANNELS.BLENDER_SETUP, { step: next });
      if (next === "skill") setSkillDir(result.skillDir);
      step = next === "skill" ? "packages" : "check";
    }
    setSetupStep("check");
    setCheck(await mainBridge.call(MAIN_CHANNELS.BLENDER_CHECK, { skillDir: skillDir() || undefined }));
  } catch (error) {
    setSetupError({ step, message: (error as Error).message });
  } finally {
    setSetupStep(null);
  }
}

export const QUALITIES: { id: BlenderQuality; label: string; edge: number | null }[] = [
  { id: "glance", label: "Quick preview", edge: 480 },
  { id: "small", label: "Sharp preview", edge: 640 },
  { id: "full", label: "Final", edge: null },
];

/** "480 × 270": the size a quality draws a film of `size` at. */
export function sizeLabel(size: string, edge: number | null): string {
  const [width = 1920, height = 1080] = size.split("x").map(Number);
  const scale = edge ? edge / Math.max(width, height) : 1;
  return `${Math.round(width * scale)} × ${Math.round(height * scale)}`;
}

/** The version worth watching: the best one that matches the scenes, else the newest. */
export function shownVersion(film: BlenderFilm, selected?: BlenderQuality): BlenderQuality | null {
  if (selected && film.versions[selected].path) return selected;
  const made = (["full", "small", "glance"] as const).filter((quality) => film.versions[quality].path);
  return made.find((quality) => !film.versions[quality].stale) ?? made.sort((a, b) => film.versions[b].updatedAt - film.versions[a].updatedAt)[0] ?? null;
}

export function progressOf(film: BlenderFilm): number {
  if (!film.job) return 0;
  const { done, total } = film.versions[film.job.quality];
  return total ? Math.floor((done / total) * 100) : 0;
}

export function statusOf(film: BlenderFilm): { text: string; warn?: true } {
  if (!film.found) return { text: "Folder not found", warn: true };
  if (film.queue) {
    if (film.queue.state === "paused") return { text: "Paused" };
    return { text: film.queue.position === null ? "Queued" : `Queued · #${film.queue.position}` };
  }
  if (film.job) return { text: `Rendering ${progressOf(film)}%` };
  if (film.error) return { text: "Render failed", warn: true };
  if (film.added && !film.versions.full.stale) return { text: "Final imported" };
  const shown = shownVersion(film);
  if (!shown) return { text: "Not rendered" };
  if (film.versions[shown].stale) return { text: "Preview outdated" };
  return { text: shown === "full" ? "Final ready" : "Preview ready" };
}

/** "1 h 12 min left". */
export function timeLeft(seconds: number): string {
  if (seconds < 60) return "Less than a minute left";
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min left` : `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

export function newShotPrompt(prompt: string, dir: string, skill: string): string {
  return `${prompt}

Make this as a Blender film in ${dir}. Follow ${skill}/SKILL.md, write the scenes and run cut.py. Check your work with still frames or the glance render, and leave the small and full renders to me: I start them in the Blender tab.`;
}

export function changePrompt(prompt: string, dir: string, skill: string): string {
  return `${prompt}

This is about the Blender film in ${dir}. Follow ${skill}/SKILL.md, and run cut.py again if the timing changes. Leave the small and full renders to me: I start them in the Blender tab.`;
}

/** What the user typed, without the instructions the two prompts above add for the agent. */
export const typedPrompt = (text: string): string => text.split(/\n\n(?:Make this as a|This is about the) Blender film in /)[0]!;
