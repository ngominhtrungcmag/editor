/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { access, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => tmpdir() },
  dialog: {},
  shell: {},
  ipcMain: { on: () => {} },
}));

const { compileProject } = await import("./projects");

const fixtureDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../tests/fixtures/orbital-basic",
);

type MockNode =
  | { kind: "element"; tag: string; props: Record<string, unknown>; children: MockNode[] }
  | { kind: "text"; value: string };

function createUniversalHarness() {
  let currentFrame = 0;
  const effects: Array<() => void> = [];

  const createElement = (tag: string): MockNode => ({
    kind: "element",
    tag,
    props: {},
    children: [],
  });

  const createTextNode = (value: string): MockNode => ({
    kind: "text",
    value: String(value),
  });

  const insertNode = (parent: MockNode, node: MockNode) => {
    if (parent.kind === "element") parent.children.push(node);
  };

  const insert = (parent: MockNode, accessor: unknown) => {
    const value = typeof accessor === "function" ? (accessor as () => unknown)() : accessor;
    if (Array.isArray(value)) {
      for (const item of value) insert(parent, item);
      return;
    }
    if (value == null || typeof value === "boolean") return;
    if (typeof value === "object" && "kind" in value) {
      insertNode(parent, value as MockNode);
    } else {
      insertNode(parent, createTextNode(String(value)));
    }
  };

  const setProp = (node: MockNode, name: string, value: unknown) => {
    if (node.kind === "element") node.props[name] = value;
  };

  const effect = (fn: () => void) => {
    effects.push(fn);
    fn();
  };

  const memo = <T>(fn: () => T) => fn;
  const createComponent = (
    Comp: ((props: Record<string, unknown>) => unknown) | string,
    props: Record<string, unknown>,
  ) => (typeof Comp === "function" ? Comp(props) : createElement(String(Comp)));

  const tagComponent = (tag: string) => (props: Record<string, unknown>) => {
    const el = createElement(tag);
    for (const key of Object.keys(props)) {
      if (key === "children") continue;
      const descriptor = Object.getOwnPropertyDescriptor(props, key);
      if (descriptor?.get) {
        effect(() => setProp(el, key, props[key]));
      } else {
        setProp(el, key, props[key]);
      }
    }
    if (props.children !== undefined) insert(el, props.children);
    return el;
  };
  const mergeProps = (...sources: Array<Record<string, unknown>>) => Object.assign({}, ...sources);
  const spread = (node: MockNode, props: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(props)) setProp(node, k, v);
  };

  const useTicker = () => ({
    frame: () => currentFrame,
    time: () => currentFrame / 30,
  });

  const flush = (frame: number) => {
    currentFrame = frame;
    for (const fn of effects) fn();
  };

  return {
    solid: { createMemo: memo },
    jsx: {
      createElement,
      createTextNode,
      insertNode,
      insert,
      setProp,
      effect,
      memo,
      createComponent,
      mergeProps,
      spread,
      useTicker,
      __inspect: (_name: string, value: unknown) => value,
      Stage: tagComponent("stage"),
      Scene: tagComponent("scene"),
      Text: tagComponent("text"),
      Image: tagComponent("image"),
      Rect: tagComponent("rect"),
    },
    flush,
  };
}

function snapshotNode(node: MockNode): unknown {
  if (node.kind === "text") return { kind: "text", value: node.value };
  return {
    kind: "element",
    tag: node.tag,
    props: { ...node.props },
    children: node.children.map(snapshotNode),
  };
}

describe("orbital-basic fixture smoke", () => {
  it("compiles tests/fixtures/orbital-basic via compileProject", async () => {
    const result = await compileProject(fixtureDir);
    if (!result.ok) throw new Error(result.error);
    expect(result.code.length).toBeGreaterThan(0);
  });

  it("mounts the compiled fixture and captures deterministic frames", async () => {
    const compiled = await compileProject(fixtureDir);
    if (!compiled.ok) throw new Error(compiled.error);

    const harness = createUniversalHarness();
    const require = (id: string) => {
      if (id === "solid-js") return harness.solid;
      if (id === "@orbital/jsx" || id === "@diffusionstudio/jsx") return harness.jsx;
      throw new Error(`Unexpected external module: ${id}`);
    };
    const module = { exports: {} as { default?: () => MockNode } };
    new Function("require", "module", "exports", compiled.code)(require, module, module.exports);

    expect(typeof module.exports.default).toBe("function");
    const stage = module.exports.default!();
    const frame0 = snapshotNode(stage) as {
      tag: string;
      children: Array<{
        tag: string;
        props: Record<string, unknown>;
        children: Array<{ tag: string; props: Record<string, unknown>; children: Array<{ value: string }> }>;
      }>;
    };

    expect(frame0.tag.toLowerCase()).toBe("stage");
    const scene = frame0.children[0]!;
    expect(scene.tag.toLowerCase()).toBe("scene");
    expect(scene.props).toMatchObject({ name: "OrbitalBasic", width: 1280, height: 720 });

    const imageNode = scene.children.find((c) => c.tag.toLowerCase() === "image");
    expect(imageNode?.props.src).toBe("images/badge.svg");

    const rectsAt0 = scene.children.filter((c) => c.tag.toLowerCase() === "rect");
    expect(rectsAt0).toHaveLength(2);
    const boxX0 = rectsAt0[0]!.props.x as number;
    const barW0 = rectsAt0[1]!.props.width as number;

    harness.flush(30);
    const frame30 = snapshotNode(stage) as typeof frame0;
    const rectsAt30 = frame30.children[0]!.children.filter((c) => c.tag.toLowerCase() === "rect");
    expect(rectsAt30[0]!.props.x as number).toBeGreaterThan(boxX0);
    expect(rectsAt30[1]!.props.width as number).toBeGreaterThan(barW0);

    harness.flush(0);
    const frame0Again = snapshotNode(stage);
    expect(frame0Again).toEqual(frame0);
  });

  it("validates assets.yml and verifies local asset files exist", async () => {
    const raw = await readFile(resolve(fixtureDir, "assets.yml"), "utf8");
    const manifest = parseYaml(raw) as {
      version: number;
      folders: string[];
      assets: Array<{ id: string; path: string; source: string; type: string }>;
    };

    expect(manifest.version).toBe(1);
    expect(manifest.folders).toContain("images");
    expect(manifest.assets.length).toBeGreaterThan(0);

    for (const asset of manifest.assets) {
      await access(resolve(fixtureDir, asset.source));
    }
  });
});
