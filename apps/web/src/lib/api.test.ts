/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { installTauriDesktop } from "./tauri-desktop";

const byok = vi.hoisted(() => ({ on: true }));
const { getSession } = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("./supabase", () => ({ supabase: { auth: { getSession } } }));
vi.mock("./byok-mode", () => ({ byokOnly: () => byok.on, CLOUD_OFF: "cloud is off" }));
vi.mock("@/components/upgrade-dialog", () => ({ showUpgradeDialog: vi.fn() }));

import { api } from "./api";

afterEach(() => vi.unstubAllGlobals());

describe("tRPC BYOK guard", () => {
  it("refuses every Cloud route before any network call", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const call of [
      () => api.generate.mutate({} as never),
      () => api.jobs.get.query({ id: "x" }),
      () => api.uploads.create.mutate({} as never),
      () => api.estimate.query({} as never),
      () => api.models.list.query(),
    ]) {
      await expect(call()).rejects.toThrow("cloud is off");
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("lets calls through in Cloud mode", async () => {
    byok.on = false;
    const fetch = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fetch);
    await api.models.list.query().catch(() => {});
    expect(fetch).toHaveBeenCalled();
    byok.on = true;
  });
});

it("requires a real session before sending Tauri API requests", async () => {
  vi.stubGlobal("window", { __TAURI__: { core: {}, event: { listen: async () => () => {} } } });
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  await installTauriDesktop();
  const fetch = vi.fn(async () => new Response(JSON.stringify([{ result: { data: {} } }])));
  vi.stubGlobal("fetch", fetch);

  getSession.mockResolvedValue({ data: { session: null } });
  await expect(api.account.get.query()).rejects.toThrow("Sign in to use online services.");
  delete window.desktop;
  await expect(api.account.get.query()).rejects.toThrow("Sign in to use online services.");
  expect(fetch).not.toHaveBeenCalled();

  getSession.mockResolvedValue({ data: { session: { access_token: "test-session-token" } } });
  await api.account.get.query();
  expect(fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    headers: expect.objectContaining({ Authorization: "Bearer test-session-token" }),
  }));
});

it.each(["browser", "Electron"])("preserves existing API authentication behavior on %s", async (platform) => {
  vi.stubGlobal("window", platform === "Electron" ? { desktop: {} } : {});
  const fetch = vi.fn(async () => new Response(JSON.stringify([{ result: { data: {} } }])));
  vi.stubGlobal("fetch", fetch);
  getSession.mockResolvedValue({ data: { session: null } });

  await api.account.get.query();
  expect(fetch).toHaveBeenCalledOnce();
});
