/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";
import { MAIN_CHANNELS } from "../main-channels";
import { registerByokIpc } from "./ipc";

import type { IpcMainEvent, WebContents } from "electron";
import type { ByokGateway } from "./gateway";

const { BYOK_DIAGNOSTICS, BYOK_GENERATE, BYOK_JOB, BYOK_JOBS, BYOK_AGENT_STATUS, CREDENTIALS_TEST } = MAIN_CHANNELS;
const appUrl = "file:///Applications/Diffusion%20Studio.app/web/index.html";
const view = { id: "byok:1", provider: "google", model: "m", status: "queued", createdAt: 1, cost: "unavailable", assets: [] };

function setup() {
  const gateway = {
    submit: vi.fn(async () => ({ job: view, saveTo: null })),
    job: vi.fn(async () => ({ job: view, saveTo: null })),
    validateCredential: vi.fn(async () => "valid"),
    diagnostics: vi.fn(() => ["safe"]),
    list: vi.fn(() => [view]),
  };
  const mainFrame = { url: `${appUrl}#/settings` };
  const contents = { mainFrame };
  const handlers = new Map<string, (payload: unknown, event: IpcMainEvent) => unknown>();
  registerByokIpc({ handle: (channel, handler) => { handlers.set(channel, handler as never); } }, gateway as unknown as ByokGateway, () => contents as WebContents, appUrl, () => true);
  return {
    gateway,
    mainFrame,
    call(channel: string, payload: unknown, frame: unknown = mainFrame, sender: unknown = contents) {
      return Promise.resolve().then(() => handlers.get(channel)!(payload, { sender, senderFrame: frame } as IpcMainEvent));
    },
  };
}

const input = { model: "gemini-3.8-flash-tts", prompt: "Hi" };
const library = { kind: "library", projectDir: "/projects/a", path: null };

describe("BYOK IPC", () => {
  it("runs the trusted top frame's requests as the desktop", async () => {
    const { call, gateway } = setup();
    await expect(call(BYOK_GENERATE, { provider: "google", input, target: library })).resolves.toEqual(view);
    expect(gateway.submit).toHaveBeenCalledWith(expect.objectContaining({ provider: "google", args: input, source: "desktop" }));
    await call(BYOK_JOB, { id: "byok:1", cancel: true });
    expect(gateway.job).toHaveBeenCalledWith("byok:1", "desktop", { cancel: true });
    await expect(call(CREDENTIALS_TEST, { provider: "fal" })).resolves.toEqual({ result: "valid" });
    expect(gateway.validateCredential).toHaveBeenCalledWith("fal");
  });

  it("accepts the editor's input images and refuses a malformed list", async () => {
    const { call, gateway } = setup();
    const image = { bytes: Uint8Array.from([1]), mediaType: "image/png", src: "refs/a.png" };
    await call(BYOK_GENERATE, { provider: "fal", input: { ...input, images: [image] }, target: library });
    expect(gateway.submit).toHaveBeenCalledTimes(1);
    for (const images of ["x", [1], [{ mediaType: "image/png" }], [{ ...image, path: "/etc/passwd" }], [{ ...image, src: 5 }], Array(9).fill(image)])
      await expect(call(BYOK_GENERATE, { provider: "fal", input: { ...input, images }, target: library })).rejects.toThrow("Invalid BYOK request");
    expect(gateway.submit).toHaveBeenCalledTimes(1);
  });

  it("rejects untrusted senders and frames", async () => {
    const { call, gateway, mainFrame } = setup();
    const payloads = [[BYOK_DIAGNOSTICS, undefined], [BYOK_GENERATE, { provider: "google", input, target: library }], [BYOK_JOB, { id: "byok:1" }], [CREDENTIALS_TEST, { provider: "fal" }], [BYOK_JOBS, undefined], [BYOK_AGENT_STATUS, undefined]] as const;
    for (const [channel, payload] of payloads) {
      await expect(call(channel, payload, { url: "https://evil.test/" })).rejects.toThrow("Untrusted");
      await expect(call(channel, payload, { url: `${appUrl}#x` })).rejects.toThrow("Untrusted"); // not the main frame
      await expect(call(channel, payload, mainFrame, {})).rejects.toThrow("Untrusted");
    }
    for (const spy of Object.values(gateway)) expect(spy).not.toHaveBeenCalled();
  });

  it("rejects malformed payloads", async () => {
    const { call, gateway } = setup();
    const bad = [
      [BYOK_GENERATE, undefined],
      [BYOK_GENERATE, { provider: "cloud", input, target: library }],
      [BYOK_GENERATE, { provider: "google", input: "x", target: library }],
      [BYOK_GENERATE, { provider: "google", input, target: library, extra: 1 }],
      [BYOK_GENERATE, { provider: "google", input, target: { kind: "library", projectDir: "relative", path: null } }],
      [BYOK_GENERATE, { provider: "google", input, target: { kind: "library", projectDir: "/p", path: 3 } }],
      [BYOK_GENERATE, { provider: "google", input, target: { kind: "disk", path: "relative.wav" } }],
      [BYOK_GENERATE, { provider: "google", input, target: { kind: "disk" } }],
      [BYOK_GENERATE, { provider: "google", input, target: { kind: "other", path: null } }],
      [BYOK_JOB, { id: "local:1" }],
      [BYOK_JOB, { id: "byok:1", cancel: "yes" }],
      [BYOK_JOB, { id: "byok:1", more: true }],
      [CREDENTIALS_TEST, { provider: "cloud" }],
      [BYOK_DIAGNOSTICS, {}],
      [BYOK_JOBS, {}],
      [BYOK_AGENT_STATUS, { x: 1 }],
    ] as const;
    for (const [channel, payload] of bad) await expect(call(channel, payload)).rejects.toThrow(/Invalid (BYOK|credential) request/);
    expect(gateway.submit).not.toHaveBeenCalled();
    expect(gateway.job).not.toHaveBeenCalled();
    expect(gateway.validateCredential).not.toHaveBeenCalled();
    expect(gateway.list).not.toHaveBeenCalled();
  });

  it("lists the desktop jobs and reports the agent socket", async () => {
    const { call, gateway } = setup();
    await expect(call(BYOK_DIAGNOSTICS, undefined)).resolves.toEqual(["safe"]);
    await expect(call(BYOK_JOBS, undefined)).resolves.toEqual([view]);
    expect(gateway.list).toHaveBeenCalledWith("desktop");
    await expect(call(BYOK_AGENT_STATUS, undefined)).resolves.toEqual({ supported: process.platform === "darwin" || process.platform === "linux", listening: true });
  });

  it("accepts a disk target with an absolute path or none", async () => {
    const { call, gateway } = setup();
    await call(BYOK_GENERATE, { provider: "google", input, target: { kind: "disk", path: "/tmp/a.wav" } });
    await call(BYOK_GENERATE, { provider: "google", input, target: { kind: "disk", path: null } });
    expect(gateway.submit).toHaveBeenCalledTimes(2);
  });
});
