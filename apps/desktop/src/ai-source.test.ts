/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiSourceStore, registerAiSourceIpc } from "./ai-source";
import { MAIN_CHANNELS } from "./main-channels";

import type { IpcMainEvent } from "electron";

const { AI_SOURCE_GET, AI_SOURCE_SET, AI_SOURCE_CHANGED, LOCAL_SPEECH_GET, LOCAL_SPEECH_SET, LOCAL_SPEECH_CHANGED } = MAIN_CHANNELS;
const appUrl = "file:///Applications/Diffusion%20Studio.app/web/index.html";
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ai-source-"));
  file = join(dir, "ai-source.json");
});
afterEach(() => rm(dir, { recursive: true }));

describe("AiSourceStore", () => {
  it("defaults to cloud, persists a switch, and falls back on a corrupt file", async () => {
    expect(new AiSourceStore(file).get()).toBe("cloud");
    await new AiSourceStore(file).set("byok");
    expect(new AiSourceStore(file).get()).toBe("byok");
    await new AiSourceStore(file).set("voicestudio-local");
    expect(new AiSourceStore(file).get()).toBe("byok");
    expect(new AiSourceStore(file).getLocalSpeechEnabled()).toBe(true);
    await writeFile(file, "{not json");
    expect(new AiSourceStore(file).get()).toBe("cloud");
    await writeFile(file, JSON.stringify({ source: "other" }));
    expect(new AiSourceStore(file).get()).toBe("cloud");
  });
});

describe("AI source IPC", () => {
  function setup(active: string | null = null) {
    const store = new AiSourceStore(file);
    const mainFrame = { url: appUrl };
    const window = { webContents: { mainFrame } };
    const handlers = new Map<string, (payload: unknown, event: IpcMainEvent) => unknown>();
    const emit = vi.fn();
    registerAiSourceIpc({ handle: (channel, handler) => { handlers.set(channel, handler as never); }, emit }, store, () => active, () => [window as never], appUrl);
    return {
      store,
      emit,
      window,
      call: (channel: string, payload: unknown, frame: unknown = mainFrame, sender: unknown = window.webContents) =>
        Promise.resolve().then(() => handlers.get(channel)!(payload, { sender, senderFrame: frame } as IpcMainEvent)),
    };
  }

  it("gets, sets and announces the change", async () => {
    const { call, emit, window, store } = setup();
    await expect(call(AI_SOURCE_GET, undefined)).resolves.toBe("cloud");
    await expect(call(AI_SOURCE_SET, { source: "byok" })).resolves.toBe("byok");
    expect(store.get()).toBe("byok");
    expect(emit).toHaveBeenCalledWith(window, AI_SOURCE_CHANGED, "byok");
    await expect(call(AI_SOURCE_SET, { source: "x" })).rejects.toThrow("Invalid");
  });

  it("toggles local speech independently from the application source", async () => {
    const { call, store, emit, window } = setup();
    await expect(call(AI_SOURCE_SET, { source: "byok" })).resolves.toBe("byok");
    await expect(call(LOCAL_SPEECH_GET, undefined)).resolves.toBe(false);
    await expect(call(LOCAL_SPEECH_SET, true)).resolves.toBe(true);
    expect(store.get()).toBe("byok");
    expect(store.getLocalSpeechEnabled()).toBe(true);
    expect(emit).toHaveBeenCalledWith(window, AI_SOURCE_CHANGED, "byok");
    expect(emit).toHaveBeenCalledWith(window, LOCAL_SPEECH_CHANGED, true);
  });

  it("refuses untrusted senders and frames", async () => {
    const { call, store, emit } = setup();
    for (const channel of [AI_SOURCE_GET, AI_SOURCE_SET, LOCAL_SPEECH_GET, LOCAL_SPEECH_SET]) {
      await expect(call(channel, { source: "byok" }, { url: "https://evil.test/" })).rejects.toThrow("Untrusted");
      await expect(call(channel, { source: "byok" }, { url: appUrl }, {})).rejects.toThrow("Untrusted");
    }
    expect(store.get()).toBe("cloud");
    expect(emit).not.toHaveBeenCalled();
  });

  it("refuses a switch while a BYOK job runs", async () => {
    const { call, store, emit } = setup("google");
    await expect(call(AI_SOURCE_SET, { source: "byok" })).rejects.toThrow("A BYOK job is still running (google). Wait for it or cancel it before switching.");
    expect(store.get()).toBe("cloud");
    expect(emit).not.toHaveBeenCalled();
  });
});
