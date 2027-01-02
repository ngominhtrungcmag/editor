/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { projectLabels, trayProjects } from "./tray-projects";
import { WindowState } from "./window-state";

it("names open projects by folder, disambiguating equal folder names with their parents", () => {
  expect(projectLabels(["/films/one/Film", "/films/one/Other"])).toEqual(["Film", "Other"]);
  const labels = projectLabels(["/films/one/Film", "/films/two/Film"]);
  expect(labels[0]).not.toBe(labels[1]);
  expect(labels).toEqual(["Film — /films/one", "Film — /films/two"]);
});

it("marks a removed worktree unavailable and keeps the same-named checkout reopenable", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbital-tray-"));
  try {
    const profile = join(root, "open-projects.json");
    const state = new WindowState(profile);
    const checkout = join(root, "checkout", "Film");
    const worktree = join(root, "worktree", "Film");
    await mkdir(checkout, { recursive: true });
    await mkdir(worktree, { recursive: true });
    state.remember(checkout);
    state.remember(worktree);

    const initial = await trayProjects(state.list());
    expect(initial.map(({ available }) => available)).toEqual([true, true]);
    await rm(dirname(worktree), { recursive: true });
    expect(await trayProjects(state.list())).toEqual([
      { dir: checkout, label: `Film — ${dirname(checkout)}`, available: true },
      { dir: worktree, label: `Film — ${dirname(worktree)}`, available: false },
    ]);

    const reopened = new WindowState(profile);
    expect(reopened.list()).toEqual([checkout, worktree]);
    await mkdir(worktree, { recursive: true });
    expect(await trayProjects(reopened.list())).toEqual(initial);

    reopened.forget(worktree);
    expect(await trayProjects(new WindowState(profile).list())).toEqual([
      { dir: checkout, label: "Film", available: true },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
