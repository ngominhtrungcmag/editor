/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubGlobal("DOMMatrix", class {});
});

import {
  Cache, Caption, CaptionType, Chars, ChildOf, Computed, Fonts, Geometry,
  Library, Playback, Root, Scene, Source, TextStyle, appendChild,
  createCompositionDefinition, createCompositionPlayer, createRuntimeWorld,
} from "@orbital/runtime";

import { check } from "./check";

import type { AssetLibrary } from "@orbital/assets";
import type { World } from "koota";
import type { ToolContext } from "../handler";

const worlds: World[] = [];
const track = <T extends World>(world: T): T => (worlds.push(world), world);

afterEach(() => {
  for (const world of worlds.splice(0)) world.destroy();
});

function setupCheckWorld(options?: {
  withCompositionFont?: boolean;
  fonts?: Array<{ family: string; source: "local" | "google" }>;
  caption?: {
    text: string;
    fontFamily?: string;
    fontSize?: number;
    width?: number;
  };
}) {
  const world = track(createRuntimeWorld("check-handler-test"));
  const root = world.get(Root)!;
  const scene = world.spawn(Scene, ChildOf(root), Playback);
  scene.add(Source, Computed, Cache);
  scene.set(Source, { value: "scene.tsx:main" });
  scene.set(Computed, { start: 0, end: 90, duration: 90, width: 1280, height: 720 });

  const rect = world.spawn(Geometry);
  rect.add(Source, Computed, Cache);
  rect.set(Source, { value: "scene.tsx:bg" });
  rect.set(Computed, { start: 0, end: 90, duration: 90, width: 1280, height: 720 });
  appendChild(world, rect, scene);

  if (options?.caption) {
    const caption = world.spawn(Geometry, Caption);
    caption.add(Source, Computed, Cache, TextStyle, Chars);
    caption.set(Source, { value: "scene.tsx:captions" });
    caption.set(Caption, { type: CaptionType.CLASSIC, colors: [] });
    caption.set(Computed, {
      start: 0,
      end: 90,
      duration: 90,
      width: options.caption.width ?? 240,
      height: 100,
    });
    caption.set(TextStyle, {
      fontFamily: options.caption.fontFamily ?? "Urbanist",
      fontSize: options.caption.fontSize ?? 48,
    });
    caption.set(Chars, { value: options.caption.text });
    appendChild(world, caption, scene);
  }

  if (options?.fonts) {
    world.set(Fonts, { list: options.fonts });
  } else if (options?.withCompositionFont) {
    world.set(Fonts, { list: [{ family: "Inter", source: "local" }] });
  }

  const fakeLibrary = {
    get: () => undefined,
  };
  world.set(Library, fakeLibrary as unknown as AssetLibrary);

  const composition = createCompositionDefinition({
    id: "main",
    width: 1280,
    height: 720,
    fps: 30,
    durationInFrames: 90,
    inputProps: {},
    fonts: [
      { family: "Inter", required: true },
      { family: "OptionalSerif", required: false },
    ],
    assets: {
      version: 1,
      folders: [],
      assets: [],
    },
  });

  const player = createCompositionPlayer({ world, scene, composition });
  const ctx = {
    requireSession: () => ({
      world,
      project: { dir: () => "/project", id: () => "test" },
      engine: { player },
    }),
  } as unknown as ToolContext;

  return { world, scene, player, ctx };
}

describe("dapi check handler preflight integration", () => {
  it("detects missing required composition font via runCompositionPreflight", async () => {
    const { ctx } = setupCheckWorld({ withCompositionFont: false });

    const result = await check({ id: "main" }, ctx);

    expect(result.stats.nodes).toBe(2);
    expect(result.issues).toEqual([
      expect.objectContaining({
        code: "source-error",
        severity: "error",
        message: expect.stringContaining('preflight=FONT_UNAVAILABLE font="Inter"'),
      }),
    ]);
  });

  it("surfaces FONT_NOT_LOADED and TEXT_OVERFLOW diagnostics for caption nodes", async () => {
    const { ctx } = setupCheckWorld({
      withCompositionFont: true,
      fonts: [{ family: "Inter", source: "local" }],
      caption: {
        fontFamily: "MissingCaptionFont",
        fontSize: 48,
        width: 200,
        text: "This caption sentence is deliberately far too long to fit within two lines at forty eight pixels wide.",
      },
    });

    const result = await check({ id: "main" }, ctx);

    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "source-error",
          severity: "error",
          node: "scene.tsx:captions",
          message: expect.stringContaining('preflight=FONT_NOT_LOADED font="MissingCaptionFont"'),
        }),
        expect.objectContaining({
          code: "source-error",
          severity: "error",
          node: "scene.tsx:captions",
          message: expect.stringContaining('preflight=TEXT_OVERFLOW cue="cue-1"'),
        }),
      ]),
    );
  });

  it("returns zero preflight errors for a clean composition and clean caption", async () => {
    const { ctx } = setupCheckWorld({
      fonts: [
        { family: "Inter", source: "local" },
        { family: "Urbanist", source: "local" },
      ],
      caption: {
        fontFamily: "Urbanist",
        fontSize: 32,
        width: 600,
        text: "Short caption",
      },
    });

    const result = await check({ id: "main" }, ctx);

    expect(result.issues).toEqual([]);
  });
});
