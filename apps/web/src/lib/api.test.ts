/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from "vitest";

const byok = vi.hoisted(() => ({ on: true }));
vi.mock("./byok-mode", () => ({ byokOnly: () => byok.on, CLOUD_OFF: "cloud is off" }));
vi.mock("./supabase", () => ({ supabase: undefined }));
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
