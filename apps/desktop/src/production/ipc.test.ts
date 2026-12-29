/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";
import { MAIN_CHANNELS } from "../main-channels";
import { registerProductionIpc } from "./ipc";

import type { IpcMainEvent, WebContents } from "electron";
import type { ProductionApi } from "./api";

vi.mock("electron", () => ({}));

const appUrl = "file:///app/index.html";

function stubApi() {
  const method = () => vi.fn(async () => ({ ok: true }) as never);
  return {
    view: method(), run: method(), shot: method(), approvePlan: method(), approveShot: method(),
    approveFinal: method(), grantRetries: method(), restoreCheckpoint: method(),
    readEvidence: vi.fn(async () => new Uint8Array([1])),
  } satisfies ProductionApi;
}

function setup() {
  const api = stubApi();
  const handlers = new Map<string, (data: unknown, event: IpcMainEvent) => unknown>();
  const frame = { url: `${appUrl}#/editor` };
  const contents = { mainFrame: frame } as unknown as WebContents;
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainEvent;
  registerProductionIpc(
    { handle: (channel: string, handler: never) => void handlers.set(channel, handler) } as never,
    api,
    (from) => (from.sender === contents ? contents : undefined),
    appUrl,
    (_event, dir) => (dir === "/film" || dir === "/film/film.orbital" ? "/film" : null),
  );
  const call = async (channel: string, data: unknown, from = event) => handlers.get(channel)!(data, from);
  return { api, call, contents, event, frame };
}

const base = { dir: "/film", stateHash: "h" };
const writes = [
  [MAIN_CHANNELS.PRODUCTION_VIEW, { dir: "/film" }, "view", ["/film", undefined]],
  [MAIN_CHANNELS.PRODUCTION_APPROVE_PLAN, base, "approvePlan", ["/film", "h", undefined]],
  [MAIN_CHANNELS.PRODUCTION_APPROVE_SHOT, { ...base, shotId: "s1", approve: false, productionId: "p" }, "approveShot", ["/film", "s1", "h", false, "p"]],
  [MAIN_CHANNELS.PRODUCTION_APPROVE_FINAL, base, "approveFinal", ["/film", "h", undefined]],
  [MAIN_CHANNELS.PRODUCTION_GRANT_RETRIES, { ...base, shotId: "s1" }, "grantRetries", ["/film", "s1", "h", undefined]],
  [MAIN_CHANNELS.PRODUCTION_RESTORE_CHECKPOINT, { ...base, checkpointId: "c" }, "restoreCheckpoint", ["/film", "c", "h", undefined]],
] as const;

describe("production IPC", () => {
  it.each(writes)("%s reaches the engine from the editor window", async (channel, data, method, args) => {
    const { api, call } = setup();
    await call(channel, data);
    expect(api[method]).toHaveBeenCalledWith(...args);
  });

  it.each(writes)("%s is refused for a foreign sender or a project that is not open", async (channel, data, method) => {
    const { api, call, contents, frame } = setup();
    const foreign = [
      { sender: { mainFrame: frame }, senderFrame: frame },
      { sender: contents, senderFrame: { url: appUrl } },
      { sender: contents, senderFrame: null },
    ] as unknown as IpcMainEvent[];
    for (const from of foreign) await expect(call(channel, data, from)).rejects.toThrow("Untrusted");
    frame.url = "https://example.com/";
    await expect(call(channel, data)).rejects.toThrow("Untrusted");
    frame.url = appUrl;
    await expect(call(channel, { ...data, dir: "/elsewhere" })).rejects.toThrow("not open");
    expect(api[method]).not.toHaveBeenCalled();
  });

  it("hands the engine the open folder, not the spelling sent", async () => {
    const { api, call } = setup();
    await call(MAIN_CHANNELS.PRODUCTION_VIEW, { dir: "/film/film.orbital" });
    expect(api.view).toHaveBeenCalledWith("/film", undefined);
  });

  it("refuses extra, missing and mistyped fields", async () => {
    const { api, call } = setup();
    const shot = { ...base, shotId: "s1", approve: true };
    for (const data of [null, "x", { dir: "/film" }, { ...shot, approve: "yes" }, { ...shot, extra: 1 }, { ...shot, shotId: "" }]) {
      await expect(call(MAIN_CHANNELS.PRODUCTION_APPROVE_SHOT, data)).rejects.toThrow("Invalid production request");
    }
    expect(api.approveShot).not.toHaveBeenCalled();
  });

  it("reads evidence of the project open in the editor window only", async () => {
    const { api, call, contents } = setup();
    await expect(call(MAIN_CHANNELS.PRODUCTION_READ_EVIDENCE, { dir: "/film", evidenceId: "e" })).resolves.toEqual({ bytes: new Uint8Array([1]) });
    expect(api.readEvidence).toHaveBeenCalledWith("/film", "e");
    await expect(call(MAIN_CHANNELS.PRODUCTION_READ_EVIDENCE, { dir: "/elsewhere", evidenceId: "e" })).rejects.toThrow("not open");
    await expect(call(MAIN_CHANNELS.PRODUCTION_READ_EVIDENCE, { dir: "/film", evidenceId: "e" }, { sender: contents, senderFrame: null } as unknown as IpcMainEvent)).rejects.toThrow("Untrusted");
    expect(api.readEvidence).toHaveBeenCalledTimes(1);
  });
});
