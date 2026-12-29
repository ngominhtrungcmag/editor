/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, expect, it, vi } from "vitest";

const saved = new Map<string, unknown>();
const showOpenProject = vi.fn(async () => false);
const openProjectWindow = vi.fn(async () => {});
vi.mock("@/init", () => ({ store: { get: (key: string) => saved.get(key) ?? null, set: (key: string, value: unknown) => saved.set(key, value) } }));
vi.mock("@/lib/desktop", () => ({ isLegacyDesktop: () => false }));
vi.mock("@/projects", () => ({ isDesktop: () => true, showOpenProject, openProjectWindow }));

const { openQuestion, opensHere, setOpenTarget } = await import("./open-target");
const project = { id: "a", dir: "/a" } as never;

beforeEach(() => {
  saved.clear();
  vi.clearAllMocks();
});

const asked = () => vi.waitFor(() => {
  const answer = openQuestion();
  if (!answer) throw new Error("not asked");
  return answer;
});

it("opens where the user says, and nowhere on cancel", async () => {
  let here = opensHere(project);
  (await asked())("this");
  expect(await here).toBe(true);

  here = opensHere(project);
  (await asked())(null);
  expect(await here).toBe(false);
  expect(openProjectWindow).not.toHaveBeenCalled();

  here = opensHere(project);
  (await asked())("new");
  expect(await here).toBe(false);
  expect(openProjectWindow).toHaveBeenCalledWith(project);
});

it("does not ask when the answer is remembered or the project is already open", async () => {
  setOpenTarget("new");
  expect(await opensHere(project)).toBe(false);
  expect(openProjectWindow).toHaveBeenCalledOnce();

  setOpenTarget(null);
  showOpenProject.mockResolvedValueOnce(true);
  expect(await opensHere(project)).toBe(false);
  expect(openQuestion()).toBeNull();
  expect(openProjectWindow).toHaveBeenCalledOnce();
});
