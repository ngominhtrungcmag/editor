/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Where a project the user opens goes: this window, or one of its own.

import { createSignal } from "solid-js";
import { store } from "@/init";
import { isLegacyDesktop } from "@/lib/desktop";
import { isDesktop, openProjectWindow, showOpenProject } from "@/projects";

import type { ProjectInfo } from "@/projects";

export type OpenTarget = "this" | "new";

const KEY = "open-project-in";

/** The remembered answer; null asks every time. */
export const openTarget = (): OpenTarget | null => {
  const saved = store.get<unknown>(KEY);
  return saved === "this" || saved === "new" ? saved : null;
};

export const setOpenTarget = (target: OpenTarget | null): void => store.set(KEY, target);

const [question, setQuestion] = createSignal<((answer: OpenTarget | null) => void) | null>(null);

/** Answers the question on screen, if there is one; see OpenProjectDialog. */
export { question as openQuestion };

function ask(): Promise<OpenTarget | null> {
  question()?.(null);
  return new Promise((resolve) => {
    setQuestion(() => (answer: OpenTarget | null) => {
      setQuestion(null);
      resolve(answer);
    });
  });
}

/**
 * Whether the caller should open `project` in this window. False when the user
 * canceled, or it is in a window of its own now: a new one, or the one that
 * already had it open.
 */
export async function opensHere(project: ProjectInfo): Promise<boolean> {
  if (!isDesktop() || isLegacyDesktop()) return true;
  if (await showOpenProject(project)) return false;
  const target = openTarget() ?? (await ask());
  if (target === "new") await openProjectWindow(project);
  return target === "this";
}
