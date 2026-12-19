/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = new Map<string, (data: unknown) => void>();
const call = vi.fn();
vi.mock("./ipc", () => ({
  mainBridge: { call, handle: (channel: string, fn: (data: unknown) => void) => void handlers.set(channel, fn) },
}));

import { MAIN_CHANNELS } from "@desktop-host/main-channels";

async function load(desktop: boolean) {
  vi.resetModules();
  handlers.clear();
  vi.stubGlobal("window", desktop ? { desktop: {} } : {});
  return import("./byok-mode");
}

beforeEach(() => call.mockReset());

describe("byok mode store", () => {
  it("is Cloud outside the desktop app and never asks main", async () => {
    const mode = await load(false);
    expect(mode.byokOnly()).toBe(false);
    expect(mode.canChooseSource()).toBe(false);
    expect(call).not.toHaveBeenCalled();
    await expect(mode.setByokOnly(true)).rejects.toThrow(/desktop/);
  });

  it("reads main at startup and follows its change event", async () => {
    call.mockResolvedValue("byok");
    const mode = await load(true);
    await vi.waitFor(() => expect(mode.byokOnly()).toBe(true));
    expect(call).toHaveBeenCalledWith(MAIN_CHANNELS.AI_SOURCE_GET, undefined);
    handlers.get(MAIN_CHANNELS.AI_SOURCE_CHANGED)!("cloud");
    expect(mode.byokOnly()).toBe(false);
  });

  it("sets through main and surfaces its rejection without changing", async () => {
    call.mockResolvedValueOnce("cloud");
    const mode = await load(true);
    call.mockResolvedValueOnce("byok");
    await mode.setByokOnly(true);
    expect(call).toHaveBeenLastCalledWith(MAIN_CHANNELS.AI_SOURCE_SET, { source: "byok" });
    expect(mode.byokOnly()).toBe(true);

    call.mockRejectedValueOnce(new Error("A BYOK job is still running (fal)."));
    await expect(mode.setByokOnly(false)).rejects.toThrow(/still running/);
    expect(mode.byokOnly()).toBe(true);
  });

  it("refuses to switch while a Cloud generation runs here", async () => {
    call.mockResolvedValueOnce("cloud");
    const mode = await load(true);
    mode.trackCloudJob(1);
    call.mockClear();
    await expect(mode.setByokOnly(true)).rejects.toThrow(/Cloud generation is still running/);
    expect(call).not.toHaveBeenCalled();
  });
});
