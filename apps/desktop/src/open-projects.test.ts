/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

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
