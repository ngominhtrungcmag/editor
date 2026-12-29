/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { OpenProjects } from "./open-projects";

import type { BrowserWindow } from "electron";

const fake = () => ({ isDestroyed: () => false }) as BrowserWindow;
const film = resolve("/films/a");

it("gives a project to one window at a time", () => {
  const projects = new OpenProjects();
  const [a, b] = [fake(), fake()];
  expect(projects.claim(a, film)).toBe(true);
  expect(projects.claim(a, film)).toBe(true);
  expect(projects.claim(b, film)).toBe(false);
  expect(projects.windowOf(join(film, "a.orbital"))).toBe(a);
  expect(() => projects.refuseElsewhere(b, film)).toThrow("another window");
  expect(() => projects.refuseElsewhere(a, film)).not.toThrow();

  projects.release(a);
  expect(projects.claim(b, film)).toBe(true);
});

it("finds the project a folder is in, through links, and not a sibling with the same prefix", () => {
  const root = mkdtempSync(join(tmpdir(), "open-projects-"));
  try {
    for (const dir of ["film/scenes", "film/nested/src", "film-2"]) mkdirSync(join(root, dir), { recursive: true });
    symlinkSync(join(root, "film"), join(root, "link"), "junction");
    const projects = new OpenProjects();
    const [a, b] = [fake(), fake()];
    projects.claim(a, join(root, "link"));
    projects.claim(b, join(root, "film/nested"));
    expect(projects.around(join(root, "film/scenes"))).toBe(join(root, "link"));
    expect(projects.around(join(root, "film"))).toBe(join(root, "link"));
    expect(projects.around(join(root, "film/nested/src"))).toBe(join(root, "film/nested"));
    expect(projects.around(join(root, "film-2"))).toBeNull();
    expect(projects.claim(b, join(root, "film"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
