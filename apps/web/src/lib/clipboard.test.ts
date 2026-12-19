/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clipboardHasMedia, hasMedia, importTauriClipboard, pastedMedia, readClipboardMedia } from "./clipboard";

const { isTauriDesktop, invokeTauriMain, readPaths } = vi.hoisted(() => ({
  isTauriDesktop: vi.fn(),
  invokeTauriMain: vi.fn(),
  readPaths: vi.fn(),
}));

vi.mock("@/lib/tauri-desktop", () => ({ isTauriDesktop, invokeTauriMain }));
vi.mock("@/lib/ipc", () => ({ mainBridge: { call: readPaths } }));

const core = {};
const read = vi.fn();

function paste(types: string[], files: Blob[] = []): ClipboardEvent {
  return { clipboardData: { types, files } } as unknown as ClipboardEvent;
}

beforeEach(() => {
  vi.resetAllMocks();
  isTauriDesktop.mockReturnValue(true);
  vi.stubGlobal("window", { __TAURI__: { core } });
  vi.stubGlobal("navigator", { clipboard: { read } });
});

afterEach(() => vi.unstubAllGlobals());

describe("Tauri clipboard", () => {
  it("prefers Finder files over an image preview and sends no paths to the host", async () => {
    invokeTauriMain.mockResolvedValue({ ok: true, data: true });
    const image = new Blob([], { type: "image/png" });
    const media = await pastedMedia(paste(["Files"], [image]));
    expect(media).toEqual({ paths: [], images: [], tauriFiles: true });
    expect(hasMedia(media)).toBe(true);
    expect(invokeTauriMain).toHaveBeenCalledExactlyOnceWith(core, expect.any(String), "clipboard:has-files", null);
  });

  it("captures image data before the native check completes", async () => {
    const { promise, resolve } = Promise.withResolvers<unknown>();
    invokeTauriMain.mockReturnValue(promise);
    const image = new Blob([], { type: "image/png" });
    const files = [image];
    const media = pastedMedia(paste(["Files"], files));
    files.length = 0;
    resolve({ ok: true, data: false });
    expect(await media).toEqual({ paths: [], images: [image] });
  });

  it.each(["text/plain", "text/rtf"])("prefers Finder files when %s is also present", async (type) => {
    invokeTauriMain.mockResolvedValue({ ok: true, data: true });
    const image = new Blob([], { type: "image/png" });
    expect(await pastedMedia(paste([type, "Files"], [image]))).toEqual({ paths: [], images: [], tauriFiles: true });
    expect(invokeTauriMain).toHaveBeenCalledExactlyOnceWith(core, expect.any(String), "clipboard:has-files", null);
  });

  it.each(["text/plain", "text/rtf"])("preserves the no-media fallback for %s without Finder files", async (type) => {
    invokeTauriMain.mockResolvedValue({ ok: true, data: false });
    const image = new Blob([], { type: "image/png" });
    expect(await pastedMedia(paste([type, "Files"], [image]))).toEqual({ paths: [], images: [] });
    expect(invokeTauriMain).toHaveBeenCalledExactlyOnceWith(core, expect.any(String), "clipboard:has-files", null);
  });

  it("leaves editor paste available on an empty or failed native check", async () => {
    invokeTauriMain.mockResolvedValueOnce({ ok: true, data: false }).mockRejectedValueOnce(new Error("Unavailable"));
    expect(hasMedia(await pastedMedia(paste([])))).toBe(false);
    expect(hasMedia(await pastedMedia(paste([])))).toBe(false);
  });

  it("offers the menu without reading until selected and avoids the web clipboard for Finder files", async () => {
    expect(clipboardHasMedia()).toBe(true);
    expect(invokeTauriMain).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    invokeTauriMain.mockResolvedValue({ ok: true, data: true });
    expect(await readClipboardMedia()).toMatchObject({ tauriFiles: true });
    expect(read).not.toHaveBeenCalled();
  });

  it("reads pictures on explicit menu paste and skips items with text", async () => {
    invokeTauriMain.mockResolvedValue({ ok: true, data: false });
    const image = new Blob([], { type: "image/png" });
    const getType = vi.fn().mockResolvedValue(image);
    read.mockResolvedValue([
      { types: ["text/plain", "image/png"], getType },
      { types: ["image/png"], getType },
    ]);
    expect(await readClipboardMedia()).toEqual({ paths: [], images: [image] });
    expect(getType).toHaveBeenCalledExactlyOnceWith("image/png");
  });

  it("forwards an empty native import as cancellation", async () => {
    invokeTauriMain.mockResolvedValue({ ok: true, data: [] });
    await expect(importTauriClipboard()).resolves.toEqual([]);
    expect(invokeTauriMain).toHaveBeenCalledExactlyOnceWith(core, expect.any(String), "clipboard:import", null);
  });

  it("rejects a malformed native import reply", async () => {
    invokeTauriMain.mockResolvedValue({ ok: true, data: null });
    await expect(importTauriClipboard()).rejects.toThrow("Invalid native clipboard import reply");
  });
});

it("continues to prefer Electron's file paths and skips Tauri IPC", () => {
  isTauriDesktop.mockReturnValue(false);
  vi.stubGlobal("window", { desktop: { getPathForFile: () => "/media/Finder.png" } });
  const image = new Blob([], { type: "image/png" });
  expect(pastedMedia(paste(["Files"], [image]))).toEqual({ paths: ["/media/Finder.png"], images: [] });
  expect(invokeTauriMain).not.toHaveBeenCalled();
});
