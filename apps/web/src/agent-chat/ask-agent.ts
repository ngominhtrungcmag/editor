/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { parseSource } from "@orbital/jsx";
import { Chars, Name, Source } from "@orbital/runtime";

import { getClipFallbackName } from "@/engine/timeline/style";
import { draft, draftKey, setActiveChat, setDraftText, setSidebarTab } from "./store";

import type { Entity, World } from "koota";

const MAX_TEXT = 80;

export function layerLabel(world: World, entity: Entity): string {
  return entity.get(Name)?.value || getClipFallbackName(world, entity);
}

/** What the layer is, what it says and which JSX element made it, so the agent can find it in the source. */
export function describeLayer(world: World, entity: Entity): string {
  const name = entity.get(Name)?.value;
  const text = (entity.get(Chars)?.value ?? "").replace(/\s+/g, " ").trim();
  // Undefined for a layer whose first write has not reached the file yet.
  const source = parseSource(entity.get(Source)?.value ?? "");
  let description = `${getClipFallbackName(world, entity)} layer`;
  if (name) description += ` "${name}"`;
  if (text) description += ` with the text "${text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text}"`;
  if (source) {
    const element = typeof source.locator === "number" ? `JSX element ${source.locator + 1} from the top` : `id "${source.locator}"`;
    description += ` (${source.file}, ${element})`;
  }
  return description;
}

/** Puts an edit request in the project's new-chat draft and shows the chat. Nothing is sent. */
export function askAgent(projectId: string, subjects: string[]): void {
  const key = draftKey(projectId, null);
  const subject = subjects.length === 1 ? `the selected ${subjects[0]}` : `these selected items:\n${subjects.map((item) => `- ${item}`).join("\n")}\n`;
  const request = `Edit ${subject}${subjects.length === 1 ? " in the current project. " : ""}Keep the existing composition and make the smallest targeted change.`;
  const current = draft(key).text.trim();
  setDraftText(key, current ? `${current}\n\n${request}` : request);
  setActiveChat(projectId, null);
  setSidebarTab("chat");
}
