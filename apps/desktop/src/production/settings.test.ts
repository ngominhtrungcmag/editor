/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MAIN_CHANNELS } from "../main-channels";
import { ProductionSettings, registerProductionSettingsIpc } from "./settings";

import type { IpcMainEvent } from "electron";

const { PRODUCTION_ENABLED_GET, PRODUCTION_ENABLED_SET, PRODUCTION_ENABLED_CHANGED } = MAIN_CHANNELS;
const appUrl = "file:///orbital/index.html";
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "production-settings-"));
  file = join(dir, "production", "settings.json");
});
afterEach(() => rm(dir, { recursive: true }));

it("defaults to enabled, persists changes, and enables on corrupt settings", async () => {
  const store = new ProductionSettings(file);
  expect(store.get()).toBe(true);
  await store.set(false);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ enabled: false });
  expect(new ProductionSettings(file).get()).toBe(false);
  await store.set(true);
  expect(new ProductionSettings(file).get()).toBe(true);
  for (const invalid of ["{not json", "null", '{"enabled":"false"}']) {
    await writeFile(file, invalid);
    expect(new ProductionSettings(file).get()).toBe(true);
  }
});

function setupIpc() {
  const store = new ProductionSettings(file);
  const windows = [appUrl, appUrl + "#/settings"].map((url) => ({ webContents: { mainFrame: { url } } }));
  const sender = windows[0]!.webContents;
  const handlers = new Map<string, (data: unknown, event: IpcMainEvent) => unknown>();
  const emit = vi.fn();
  registerProductionSettingsIpc({ handle: (channel, handler) => { handlers.set(channel, handler as never); }, emit }, store, () => windows as never, appUrl);
  const call = (channel: string, data: unknown, event = { sender, senderFrame: sender.mainFrame }) =>
    Promise.resolve().then(() => handlers.get(channel)!(data, event as IpcMainEvent));
  return { call, emit, sender, store, windows };
}

it("rejects untrusted senders and bad payloads without changing the setting", async () => {
  const { call, emit, sender, store } = setupIpc();
  for (const [channel, data] of [[PRODUCTION_ENABLED_GET, undefined], [PRODUCTION_ENABLED_SET, false]] as const) {
    await expect(call(channel, data, { sender, senderFrame: { url: appUrl } })).rejects.toThrow("Untrusted");
    await expect(call(channel, data, { sender: { mainFrame: sender.mainFrame }, senderFrame: sender.mainFrame })).rejects.toThrow("Untrusted");
  }
  await expect(call(PRODUCTION_ENABLED_GET, true)).rejects.toThrow("Invalid");
  await expect(call(PRODUCTION_ENABLED_SET, "false")).rejects.toThrow("Invalid");
  expect(store.get()).toBe(true);
  expect(emit).not.toHaveBeenCalled();
});

it("gets and sets without a project and broadcasts committed changes to every window in order", async () => {
  const { call, emit, windows } = setupIpc();
  await expect(call(PRODUCTION_ENABLED_GET, undefined)).resolves.toBe(true);
  await expect(Promise.all([call(PRODUCTION_ENABLED_SET, false), call(PRODUCTION_ENABLED_SET, true)])).resolves.toEqual([false, true]);
  expect(emit.mock.calls).toEqual([false, true].flatMap((enabled) => windows.map((window) => [window, PRODUCTION_ENABLED_CHANGED, enabled])));
  expect(new ProductionSettings(file).get()).toBe(true);
});

it("retains the real value on a failed write and allows a retry", async () => {
  const { call, emit } = setupIpc();
  await mkdir(file, { recursive: true });
  await expect(call(PRODUCTION_ENABLED_SET, false)).rejects.toThrow();
  await expect(call(PRODUCTION_ENABLED_GET, undefined)).resolves.toBe(true);
  expect(emit).not.toHaveBeenCalled();
  await rm(file, { recursive: true });
  await expect(call(PRODUCTION_ENABLED_SET, false)).resolves.toBe(false);
});
