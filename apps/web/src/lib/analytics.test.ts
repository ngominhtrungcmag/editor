/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, test, vi } from "vitest";

const { mutate, call, initSentry } = vi.hoisted(() => ({
  mutate: vi.fn().mockResolvedValue(undefined),
  call: vi.fn().mockResolvedValue(undefined),
  initSentry: vi.fn(),
}));

vi.mock("@/lib/api", () => ({ api: { events: { track: { mutate } } } }));
vi.mock("@/lib/ipc", () => ({ mainBridge: { call } }));
vi.mock("@sentry/solid", () => ({ init: initSentry }));
vi.mock("solid-js/web", () => ({ render: vi.fn() }));
vi.mock("../app", () => ({ default: vi.fn() }));
vi.mock("../init", () => ({ store: { get: vi.fn() } }));
vi.mock("./persist-route", () => ({ restoreLastRoute: vi.fn() }));
vi.mock("./media-resources", () => ({ connectMediaResources: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.resetModules();
});

function production() {
  vi.stubEnv("DEV", false);
  vi.stubEnv("PROD", true);
  vi.stubEnv("MODE", "production");
  vi.stubGlobal("APP_VERSION", "test");
}

test.each(["native marker", "Legacy build mode"])("suppresses production renderer telemetry with %s", async (runtime) => {
  production();
  const invoke = vi.fn();
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    documentElement: { dataset: {} },
    getElementById: vi.fn(),
  });
  vi.stubGlobal("FileSystemHandle", class {});
  vi.stubGlobal("window", runtime === "native marker"
    ? { __LEGACY__: { core: { invoke } }, desktop: { platform: "darwin" } }
    : { desktop: { platform: "darwin" } });
  if (runtime === "Legacy build mode") vi.stubEnv("MODE", "legacy");
  vi.useFakeTimers();

  await import("../index");
  const { setAnalyticsSession, track } = await import("./analytics");
  setAnalyticsSession("test-session");
  track("app_opened");
  await vi.advanceTimersByTimeAsync(65_000);

  expect(vi.getTimerCount()).toBe(0);
  expect(mutate).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
  expect(initSentry).not.toHaveBeenCalled();
});

test("keeps production Electron analytics wired", async () => {
  production();
  vi.stubGlobal("window", { desktop: { platform: "darwin" } });
  vi.useFakeTimers();
  const { initAnalytics, setAnalyticsSession, track } = await import("./analytics");
  initAnalytics();
  setAnalyticsSession(null);
  track("app_opened");
  await vi.advanceTimersByTimeAsync(5_000);

  expect(call).toHaveBeenCalledWith("analytics:configure", expect.objectContaining({ token: null }));
  expect(mutate).toHaveBeenCalledWith(expect.objectContaining({
    source: "desktop",
    events: [expect.objectContaining({ name: "app_opened", props: {} })],
  }));
});
