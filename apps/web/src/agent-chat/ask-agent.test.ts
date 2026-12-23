/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from "vitest";
import { createWorld } from "koota";
import { Chars, Geometry, GeometryType, Name, Source } from "@orbital/runtime";

vi.hoisted(() => vi.stubGlobal("DOMMatrix", class {}));
vi.mock("./store", () => ({}));

import { describeLayer } from "./ask-agent";

it("tells the agent what an unnamed layer is, what it says and where it is written", () => {
  const world = createWorld();
  const text = [Geometry({ value: GeometryType.TEXT }), Chars({ value: "Hello\n  world" })] as const;

  expect(describeLayer(world, world.spawn(...text, Source({ value: "src/index.tsx:0" }))))
    .toBe('Text layer with the text "Hello world" (src/index.tsx, JSX element 1 from the top)');
  expect(describeLayer(world, world.spawn(...text, Name({ value: "Title" }), Source({ value: "src/index.tsx:hero" }))))
    .toBe('Text layer "Title" with the text "Hello world" (src/index.tsx, id "hero")');
  expect(describeLayer(world, world.spawn(Geometry({ value: GeometryType.TEXT }), Source({ value: "pending-1" })))).toBe("Text layer");
});
