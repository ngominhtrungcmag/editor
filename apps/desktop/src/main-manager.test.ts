/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";

const on = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ ipcMain: { on } }));

import { ByokError } from "@diffusionstudio/dapi";
import { MAIN_CHANNELS } from "./main-channels";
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
