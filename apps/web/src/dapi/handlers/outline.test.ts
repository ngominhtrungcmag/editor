/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubGlobal("DOMMatrix", class {});
});

import { Cache, ChildOf, Computed, Geometry, Group, Name, Root, Scene, Source, appendChild, createRuntimeWorld } from "@orbital/runtime";

import { outline } from "./outline";

import type { Entity, World } from "koota";
import type { ToolContext } from "../handler";

let world: World;
afterEach(() => world.destroy());

function setup() {
  world = createRuntimeWorld("outline-test");
  const spans: [Entity, number, number][] = [];
  const node = (parent: Entity | null, trait: typeof Scene | typeof Group | typeof Geometry, name: string, source: string, start: number, end: number) => {
    const entity = parent ? world.spawn(trait) : world.spawn(trait, ChildOf(world.get(Root)!));
    entity.add(Source, Computed, Cache, Name);
    entity.set(Source, { value: source });
    entity.set(Name, { value: name });
    spans.push([entity, start, end]);
    if (parent) appendChild(world, entity, parent);
    return entity;
  };
  const scene = node(null, Scene, "Main", "index.tsx:main", 0, 300);
  const intro = node(scene, Group, "Intro", "Episode.tsx:shot", 0, 90);
  node(scene, Group, "Proof", "Episode.tsx:shot", 90, 300);
  for (let i = 0; i < 5; i++) node(intro, Geometry, "", "fx.tsx:dust", 0, 90);
  // Last: appending a child resets its parent's span.
  for (const [entity, start, end] of spans) entity.set(Computed, { start, end, duration: end - start });
  return { requireSession: () => ({ world }) } as unknown as ToolContext;
}

it("lists scenes, then what a scene holds with times and sources, folding a loop's identical items", async () => {
  const ctx = setup();
  expect((await outline({}, ctx)).outline).toBe('scene "Main" [0..10] <index.tsx:main> (+7 inside)');
  expect(await outline({ id: "main" }, ctx)).toEqual({
    truncated: false,
    outline: [
      'scene "Main" [0..10] <index.tsx:main>',
      '  group "Intro" [0..3] <Episode.tsx:shot>',
      "    shape [0..3] <fx.tsx:dust>",
      "    … 4 more like it",
      '  group "Proof" [3..10]',
    ].join("\n"),
  });
  expect((await outline({ id: "main", depth: 1 }, ctx)).outline).toContain('"Intro" [0..3] <Episode.tsx:shot> (+5 inside)');
  expect((await outline({ id: "main", start: 4, end: 5 }, ctx)).outline).toBe('scene "Main" [0..10] <index.tsx:main>\n  group "Proof" [3..10] <Episode.tsx:shot>');
});
