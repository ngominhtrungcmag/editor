/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from "vitest";
import { PersistRoute, restoreLastRoute } from "./persist-route";

const { store, route } = vi.hoisted(() => ({
  store: { get: vi.fn(), set: vi.fn() },
  route: { pathname: "/", search: "" },
}));

vi.mock("@/init", () => ({ store }));
vi.mock("@solidjs/router", () => ({ useLocation: () => route }));
vi.mock("solid-js", async (importOriginal) => ({
  ...await importOriginal<typeof import("solid-js")>(),
  createEffect: (effect: () => void) => effect(),
}));

function setup(legacy = true, hash = "", search = "", desktop = true) {
  const location = { hash, search };
  vi.stubGlobal("window", { location, desktop: desktop ? {} : undefined, __LEGACY__: legacy ? {} : undefined });
  return location;
}

function persist(pathname: string, search = "") {
  Object.assign(route, { pathname, search });
  PersistRoute();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it.each(["home", "projects", "drafts", "settings"])("restores the safe %s dashboard", (view) => {
  const location = setup();
  store.get.mockReturnValue(view);
  restoreLastRoute();
  expect(store.get).toHaveBeenCalledWith("last-legacy-dashboard.v1");
  expect(location.hash).toBe(`/?dashboard=${view}`);
});

it.each([
  null, { dashboard: "home" }, "/projects/missing", "/projects/untrusted?project=/tmp/fixture",
  "drafts&checkout=fixture", "billing", "mcp", "ai-providers",
])("leaves the default dashboard for invalid saved state %j", (value) => {
  const location = setup();
  store.get.mockReturnValue(value);
  restoreLastRoute();
  expect(location.hash).toBe("");
});

it("leaves the default dashboard when stored JSON is malformed", () => {
  const location = setup();
  store.get.mockImplementation(() => { throw new SyntaxError(); });
  restoreLastRoute();
  expect(location.hash).toBe("");
});

it.each([
  ["#/projects/native", "?session=handoff"],
  ["#/auth/callback?code=fixture", ""],
  ["#/?dashboard=home", ""],
  ["", "?session=handoff"],
])("preserves explicit hashes and startup sessions (%s %s)", (hash, search) => {
  const location = setup(true, hash, search);
  store.get.mockReturnValue("drafts");
  restoreLastRoute();
  expect(location.hash).toBe(hash);
  expect(store.get).not.toHaveBeenCalled();
});

it("remembers only the safe guest dashboard view", () => {
  setup();
  persist("/", "?dashboard=ai-providers&checkout=fixture&token=fixture&collection=fixture");
  persist("/", "?dashboard=drafts&project=%2Ftmp%2Ffixture");
  persist("/", "?dashboard=mcp");
  persist("/", "?dashboard=account");
  persist("/", "?dashboard=drafts&dashboard=projects");
  persist("/auth/callback", "?code=fixture");
  expect(store.set.mock.calls).toEqual([
    ["last-legacy-dashboard.v1", "settings"],
    ["last-legacy-dashboard.v1", "drafts"],
  ]);
});

it.each(["approved", "missing", "untrusted"])("uses the project list after visiting a %s project", (id) => {
  const location = setup(true, `#/projects/${id}`, "?session=handoff");
  persist(`/projects/${id}`, "?project=%2Ftmp%2Ffixture&token=fixture");
  expect(store.set.mock.calls).toEqual([["last-legacy-dashboard.v1", "projects"]]);
  expect(location.hash).toBe(`#/projects/${id}`);
});

it("preserves Electron route storage and restore", () => {
  const location = setup(false);
  persist("/projects/project-a", "?project=fixture&checkout=fixture");
  expect(store.set.mock.calls).toEqual([["last-route.v2", "/projects/project-a?project=fixture"]]);
  store.get.mockReturnValue("/projects/project-a?project=fixture");
  restoreLastRoute();
  expect(store.get).toHaveBeenCalledWith("last-route.v2");
  expect(location.hash).toBe("/projects/project-a?project=fixture");
});

it("keeps route persistence off in the browser", () => {
  setup(false, "", "", false);
  persist("/", "?dashboard=drafts");
  expect(store.set).not.toHaveBeenCalled();
});
