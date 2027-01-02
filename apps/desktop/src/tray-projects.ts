/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { stat } from "node:fs/promises";
import { basename, dirname } from "node:path";

/** Folder names for the open projects, adding the parent folder when two share a name. */
export function projectLabels(dirs: string[]): string[] {
  const counts = new Map<string, number>();
  for (const dir of dirs) {
    const name = basename(dir);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return dirs.map((dir) => {
    const name = basename(dir);
    return (counts.get(name) ?? 0) > 1 ? `${name} — ${dirname(dir)}` : name;
  });
}

/** Probe current availability without changing the remembered paths. */
export async function trayProjects(dirs: string[]) {
  const labels = projectLabels(dirs);
  return Promise.all(dirs.map(async (dir, index) => ({
    dir,
    label: labels[index]!,
    available: await stat(dir).then((entry) => entry.isDirectory(), () => false),
  })));
}
