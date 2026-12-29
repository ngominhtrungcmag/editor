/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubGlobal("DOMMatrix", class {});
});

vi.mock("@orbital/runtime", async (original) => ({
  ...await original<typeof import("@orbital/runtime")>(),
  entityQuad: (_world: unknown, node: { get(t: unknown): { width: number; height: number } }) => {
    const { width, height } = node.get((runtime as typeof import("@orbital/runtime")).Computed);
    return [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
  },
  getAsset: () => ({ type: "IMAGE", source: "plate.png", width: 100, height: 100 }),
  getCameraMatrix: () => [],
}));

import * as runtime from "@orbital/runtime";
import { inspectFrame, remoteSources } from "./production-frame";

import type { World } from "koota";

const { AssetId, Cache, ChildOf, Color, Computed, Geometry, Host, Paint, PaintType, Playback, Root, Scene, Source, TextStyle, appendChild, createRuntimeWorld } = runtime;
const worlds: World[] = [];
afterEach(() => { for (const world of worlds.splice(0)) world.destroy(); });

function setup() {
  const world = createRuntimeWorld("production-frame-test");
  worlds.push(world);
  const scene = world.spawn(Scene, ChildOf(world.get(Root)!), Playback, Source, Computed, Cache);
  scene.set(Computed, { width: 100, height: 100 });
  const add = (name: string, width: number, height: number) => {
    const node = world.spawn(Geometry, Source, Computed, Cache);
    node.set(Source, { value: name });
    node.set(Computed, { width, height, opacity: 1, visibility: 1 });
    appendChild(world, node, scene);
    return node;
  };
  const plate = add("plate", 100, 100);
  plate.add(Paint, AssetId);
  plate.set(Paint, { value: PaintType.IMAGE });
  const inspect = () => inspectFrame(world, scene, { width: 100, height: 100, scale: 1 }, { width: 100, height: 100 }, 0, [], true).fullFrameImages;
  return { world, add, inspect };
}

describe("full-frame images", () => {
  it("are not topmost under a big shape", () => {
    const { add, inspect } = setup();
    add("shape", 40, 40).add(Color);
    expect(inspect()).toMatchObject([{ node: "plate", topmost: false }]);
  });

  it("stay topmost under a big shape nobody can see", () => {
    const { add, inspect } = setup();
    const veil = add("veil", 100, 100);
    veil.add(Color);
    veil.set(Computed, { width: 100, height: 100, opacity: 0.02, visibility: 1 });
    expect(inspect()).toMatchObject([{ node: "plate", topmost: true }]);
  });

  it("stay topmost under a tiny shape", () => {
    const { add, inspect } = setup();
    add("dot", 10, 10).add(Color);
    expect(inspect()).toMatchObject([{ node: "plate", topmost: true }]);
  });
});

describe("remote sources", () => {
  it("lists html media and textures from the network, not local files or the app's own fonts", () => {
    const { world, add } = setup();
    world.spawn(TextStyle).set(TextStyle, { fontFamily: "Urbanist" });
    const element = (attributes: Record<string, string>, src?: string) => ({ src, getAttribute: (name: string) => attributes[name] ?? null });
    add("html", 10, 10).add(Host({
      element: { querySelectorAll: () => [element({}, "https://a.test/i.png"), element({ style: "background:url('https://a.test/b.png')" }), element({}, "file:///x.png")] },
      inspection3D: { scene: { traverse: (visit: (o: object) => void) => visit({ material: { map: { isTexture: true, image: { src: "https://a.test/t.jpg" } } } }) } },
    } as never));
    expect(remoteSources(world)).toEqual(["https://a.test/b.png", "https://a.test/i.png", "https://a.test/t.jpg"]);
  });
});
