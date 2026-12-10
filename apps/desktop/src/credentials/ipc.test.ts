/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { IpcMainEvent, WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { MAIN_CHANNELS } from "../main-channels";
import { registerCredentialIpc } from "./ipc";
import type { CredentialVault } from "./vault";

const { CREDENTIALS_STATUS, CREDENTIALS_SAVE, CREDENTIALS_ENABLE, CREDENTIALS_REMOVE, CREDENTIALS_AGENT_ACCESS } = MAIN_CHANNELS;
const appUrl = "file:///Applications/Diffusion%20Studio.app/web/index.html";

function setup() {
  const vault = { status: vi.fn(), save: vi.fn(), enable: vi.fn(), remove: vi.fn(), setAgentAccess: vi.fn() };
  const mainFrame = { url: `${appUrl}#/settings` };
  const contents = { mainFrame };
  const handlers = new Map<string, (payload: unknown, event: IpcMainEvent) => unknown>();
  registerCredentialIpc({ handle: (channel, handler) => { handlers.set(channel, handler as never); } },
    vault as unknown as CredentialVault, () => contents as WebContents, appUrl);
  return {
    vault,
    mainFrame,
    call(channel: string, payload: unknown, frame: unknown = mainFrame, sender: unknown = contents) {
      return handlers.get(channel)!(payload, { sender, senderFrame: frame } as IpcMainEvent);
    },
  };
}

it("accepts each request from the app top frame", () => {
  const { call, vault } = setup();
  call(CREDENTIALS_STATUS, undefined);
  call(CREDENTIALS_SAVE, { provider: "google", key: "fixture" });
  call(CREDENTIALS_ENABLE, { provider: "google", enabled: false });
  call(CREDENTIALS_REMOVE, { provider: "fal" });
  call(CREDENTIALS_AGENT_ACCESS, { provider: "fal", allowed: true });
  expect(vault.status).toHaveBeenCalledOnce();
  expect(vault.save).toHaveBeenCalledWith("google", "fixture");
  expect(vault.enable).toHaveBeenCalledWith("google", false);
  expect(vault.remove).toHaveBeenCalledWith("fal");
  expect(vault.setAgentAccess).toHaveBeenCalledWith("fal", true);
});

it("rejects invalid shapes, providers, field types and extra properties", () => {
  const { call, vault } = setup();
  const invalid = [
    [CREDENTIALS_STATUS, {}],
    [CREDENTIALS_SAVE, null],
    [CREDENTIALS_SAVE, { provider: "google", key: 1 }],
    [CREDENTIALS_SAVE, { provider: "cloud", key: "fixture" }],
    [CREDENTIALS_SAVE, { provider: "google", key: "fixture", allowed: true }],
    [CREDENTIALS_ENABLE, { provider: "google", enabled: "false" }],
    [CREDENTIALS_REMOVE, ["fal"]],
    [CREDENTIALS_AGENT_ACCESS, { provider: "fal", allowed: 1 }],
  ] as const;
  for (const [channel, payload] of invalid) {
    expect(() => call(channel, payload)).toThrow("Invalid credential request");
  }
  for (const spy of Object.values(vault)) expect(spy).not.toHaveBeenCalled();
});

it("rejects detached frames, iframes, other windows and a navigated app window", () => {
  const { call, mainFrame, vault } = setup();
  const payload = { provider: "fal", allowed: true };
  expect(() => call(CREDENTIALS_AGENT_ACCESS, payload, null)).toThrow("Untrusted credential request");
  expect(() => call(CREDENTIALS_AGENT_ACCESS, payload, { ...mainFrame })).toThrow("Untrusted credential request");
  expect(() => call(CREDENTIALS_AGENT_ACCESS, payload, mainFrame, { mainFrame })).toThrow("Untrusted credential request");
  mainFrame.url = "file:///tmp/index.html";
  expect(() => call(CREDENTIALS_AGENT_ACCESS, payload)).toThrow("Untrusted credential request");
  expect(vault.setAgentAccess).not.toHaveBeenCalled();
});
