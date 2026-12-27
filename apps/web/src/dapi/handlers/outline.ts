/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  AssetId, Cache, CaptionDecoderHandle, Chars, Computed, FrameRate, Hidden, Library, Name, Scene, Source, Workarea, getParentEntity,
} from "@orbital/runtime";

import { kindOf } from "./check";
import { resolveNode } from "../lib/nodes";

import type { Entity, World } from "koota";
import type { ToolHandler } from "../handler";

const DEFAULT_DEPTH = 3;
const MAX_LINES = 200;
const MAX_CUES = 80;
const TEXT_MAX = 90;

const short = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > TEXT_MAX ? `${line.slice(0, TEXT_MAX - 1)}…` : line;
};

/** The scene a node plays in; the node itself when it is one, or has none. */
function sceneOf(entity: Entity): Entity {
  for (let at: Entity | null | undefined = entity; at; at = getParentEntity(at)) if (at.has(Scene)) return at;
  return entity;
}

function countBelow(entity: Entity): number {
  return (entity.get(Cache)?.children ?? []).reduce((sum, child) => sum + 1 + countBelow(child), 0);
}

export const outline: ToolHandler<"outline"> = async ({ id, depth, start, end }, ctx) => {
  const { world } = ctx.requireSession();
  const lines: string[] = [];
  let truncated = false;
  const add = (line: string) => {
    if (lines.length < MAX_LINES) lines.push(line);
    else truncated = true;
  };

  const roots = id === undefined ? [...world.query(Scene, Computed)] : [resolveNode(world, id)];
  for (const root of roots) {
    const scene = sceneOf(root);
    const zero = scene.get(Computed)!.start + (scene.get(Workarea)?.start ?? 0);
    const fps = world.get(FrameRate)?.value ?? 30;
    walk(root, 0, {
      world, zero, fps, add,
      depth: id === undefined ? 0 : (depth ?? DEFAULT_DEPTH),
      from: start === undefined ? -Infinity : zero + start * fps,
      to: end === undefined ? Infinity : zero + end * fps,
    });
  }
  return { outline: lines.join("\n"), truncated };
};

type Walk = { world: World; depth: number; zero: number; fps: number; from: number; to: number; add(line: string): void };

/** `above` is the source the previous sibling printed: a run of clips from one element names it once. */
function walk(entity: Entity, level: number, options: Walk, above?: string): void {
  const { world, depth, zero, fps, from, to, add } = options;
  const seconds = (frames: number) => Math.round((frames / fps) * 100) / 100;
  const { start, end } = entity.get(Computed)!;
  const indent = "  ".repeat(level);
  const children = (entity.get(Cache)?.children ?? []).filter((child) => {
    const span = child.get(Computed);
    return span && span.start < to && span.end > from;
  });
  const asset = entity.get(AssetId)?.value;
  const stamp = entity.get(Source)?.value;
  const below = level >= depth ? countBelow(entity) : 0;
  add(indent + [
    kindOf(entity),
    label(entity),
    `[${seconds(start - zero)}..${seconds(end - zero)}]`,
    entity.has(Hidden) && "hidden",
    asset && `asset=${world.get(Library)?.get(asset)?.path ?? asset}`,
    stamp && stamp !== above && `<${stamp}>`,
    below > 0 && `(+${below} inside)`,
  ].filter(Boolean).join(" "));

  const cues = (entity.get(CaptionDecoderHandle)?.groups ?? []).filter((words) =>
    start + words[0]!.start * fps < to && start + words.at(-1)!.end * fps > from);
  for (const words of cues.slice(0, MAX_CUES)) {
    add(`${indent}  ${seconds(start - zero + words[0]!.start * fps)}s ${short(words.map((word) => word.text).join(" "))}`);
  }
  if (cues.length > MAX_CUES) add(`${indent}  … ${cues.length - MAX_CUES} more caption lines`);

  if (level >= depth) return;
  // A loop's items differ only in place (dust, grid lines): one line stands for the run.
  for (let i = 0; i < children.length; ) {
    const child = children[i]!;
    let run = 1;
    while (i + run < children.length && alike(child, children[i + run]!)) run++;
    walk(child, level + 1, options, i > 0 ? children[i - 1]!.get(Source)?.value : undefined);
    if (run > 1) add(`${indent}  … ${run - 1} more like it`);
    i += run;
  }
}

function label(entity: Entity): string {
  const text = entity.get(Chars)?.value || entity.get(Name)?.value;
  return text ? JSON.stringify(short(text)) : "";
}

function alike(a: Entity, b: Entity): boolean {
  const stamp = a.get(Source)?.value;
  const [x, y] = [a.get(Computed)!, b.get(Computed)!];
  return !!stamp && stamp === b.get(Source)?.value && label(a) === label(b) && x.start === y.start && x.end === y.end;
}
