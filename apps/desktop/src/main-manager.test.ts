/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";

const on = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ ipcMain: { on } }));

import { ByokError } from "@orbital/dapi";
import { MAIN_CHANNELS, MAIN_WIRE } from "./main-channels";
import { mainBridge } from "./main-manager";

async function reply(thrown: unknown) {
  mainBridge.handle(MAIN_CHANNELS.BYOK_JOBS, () => {
    throw thrown;
  });
  const send = vi.fn();
  await on.mock.calls[0]![1]({ sender: { isDestroyed: () => false, send } }, { id: "1", channel: MAIN_CHANNELS.BYOK_JOBS });
  return send.mock.calls[0]![1];
}

describe("main bridge failure replies", () => {
  it("carries the ByokError reason, else the code, else nothing; message unchanged", async () => {
    await expect(reply(new ByokError("invalid-input", "no-credential", "no key"))).resolves.toEqual({ id: "1", ok: false, error: "no key", code: "no-credential" });
    expect(await reply(Object.assign(new Error("x"), { code: "not-found" }))).toMatchObject({ code: "not-found" });
    expect(await reply(new Error("plain"))).toEqual({ id: "1", ok: false, error: "plain" });
  });
});

it("sends resource changes to a page still loading after its startup snapshot", () => {
  const send = vi.fn();
  const window = {
    isDestroyed: () => false,
    webContents: { isLoading: () => true, send },
  } as unknown as import("electron").BrowserWindow;
  const resources = { totalMemory: 16 * 1024 ** 3, memoryPressure: true, thermalPressure: false, windowCount: 2 };

  mainBridge.emit(window, MAIN_CHANNELS.MEDIA_RESOURCES_CHANGED, resources);
  mainBridge.emit(window, MAIN_CHANNELS.APP_FLUSH_REQUESTED, { id: "flush", unloading: true });

  expect(send).toHaveBeenCalledExactlyOnceWith(MAIN_WIRE.EVENT, {
    channel: MAIN_CHANNELS.MEDIA_RESOURCES_CHANGED,
    data: resources,
  });
});
