/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { ShotContract } from "./production";
import { production } from "./tools/production";

const shot = {
  id: "shot-2", scene: "main", start: 120, end: 240, purpose: "The badge stays the same",
  subjects: [{ id: "badge", description: "blue badge", node: "badge" }],
  requirements: [{ id: "same", gate: "G3", text: "The badge has its size from shot 1", severity: "critical" }],
  checks: [{ id: "size", severity: "critical", kind: "size", subject: "badge", at: 150, width: 0.1, tolerance: 0.01 }],
  keyframes: [120, 239], continuity: [], allowedDeviations: [], forbidden: [], references: [],
};
const messages = (change: object) => ShotContract.safeParse({ ...shot, ...change }).error?.issues.map(({ message }) => message) ?? [];

it("accepts a shot whose checks fit it", () => expect(messages({})).toEqual([]));

it("refuses a plan that could not be judged", () => {
  expect(messages({ checks: [{ ...shot.checks[0], at: 60 }] })).toEqual([expect.stringContaining("120 to 240")]);
  expect(messages({ checks: [{ ...shot.checks[0], subject: "bagde" }] })).toEqual([expect.stringContaining("not one of the shot's subjects")]);
  expect(messages({ checks: [{ id: "jump", severity: "major", kind: "max-step", subject: "badge", from: 120, to: 241, limit: 0.1 }] })).toHaveLength(1);
  expect(messages({ keyframes: [240] })).toEqual(["frame 240 is outside the shot"]);
  expect(messages({ requirements: [{ ...shot.requirements[0], gate: "G2" }] })).toHaveLength(1);
});

it("takes the film skill page's example plan as written", () => {
  const page = readFileSync(fileURLToPath(new URL("../../../docs/skills/film-production.md", import.meta.url)), "utf8");
  const { intent, shots } = JSON.parse(/```json\n([\s\S]*?)```/.exec(page)![1]!);
  expect(production.input.safeParse({ operation: "create", intent }).error).toBeUndefined();
  expect(production.input.safeParse({ operation: "plan", shots }).error).toBeUndefined();
  for (const item of shots) expect(ShotContract.safeParse(item).error).toBeUndefined();
});
