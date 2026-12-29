/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from "vitest";
import { projectLabels } from "./tray-projects";

it("names open projects by folder, disambiguating equal folder names with their parents", () => {
  expect(projectLabels(["/films/one/Film", "/films/one/Other"])).toEqual(["Film", "Other"]);
  const labels = projectLabels(["/films/one/Film", "/films/two/Film"]);
  expect(labels[0]).not.toBe(labels[1]);
  expect(labels).toEqual(["Film — /films/one", "Film — /films/two"]);
});
