/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clipboardHasMedia, hasMedia, importLegacyClipboard, pastedMedia, readClipboardMedia } from "./clipboard";

const { isLegacyDesktop, invokeLegacyMain, readPaths } = vi.hoisted(() => ({
  isLegacyDesktop: vi.fn(),
  invokeLegacyMain: vi.fn(),
  readPaths: vi.fn(),
}));

vi.mock("@/lib/desktop", () => ({ isLegacyDesktop, invokeLegacyMain }));
vi.mock("@/lib/ipc", () => ({ mainBridge: { call: readPaths } }));

const core = {};
const read = vi.fn();

function paste(types: string[], files: Blob[] = []): ClipboardEvent {
  return { clipboardData: { types, files } } as unknown as ClipboardEvent;
}

beforeEach(() => {
  vi.resetAllMocks();
  isLegacyDesktop.mockReturnValue(true);
  vi.stubGlobal("window", { __LEGACY__: { core } });
  vi.stubGlobal("navigator", { clipboard: { read } });
});

afterEach(() => vi.unstubAllGlobals());

describe("Legacy clipboard", () => {
  it("prefers Finder files over an image preview and sends no paths to the host", async () => {
    invokeLegacyMain.mockResolvedValue({ ok: true, data: true });
    const image = new Blob([], { type: "image/png" });
    const media = await pastedMedia(paste(["Files"], [image]));
    expect(media).toEqual({ paths: [], images: [], legacyFiles: true });
    expect(hasMedia(media)).toBe(true);
    expect(invokeLegacyMain).toHaveBeenCalledExactlyOnceWith(core, expect.any(String), "clipboard:has-files", null);
  });

  it("captures image data before the native check completes", async () => {
    const { promise, resolve } = Promise.withResolvers<unknown>();
    invokeLegacyMain.mockReturnValue(promise);
    const image = new Blob([], { type: "image/png" });
    const files = [image];
    const media = pastedMedia(paste(["Files"], files));
    files.length = 0;
    resolve({ ok: true, data: false });
    expect(await media).toEqual({ paths: [], images: [image] });
  });

  it.each(["text/plain", "text/rtf"])("prefers Finder files when %s is also present", async (type) => {
    invokeLegacyMain.mockResolvedValue({ ok: true, data: true });
    const image = new Blob([], { type: "image/png" });
    expect(await pastedMedia(paste([type, "Files"], [image]))).toEqual({ paths: [], images: [], legacyFiles: true });
    expect(invokeLegacyMain).toHaveBeenCalledExactlyOnceWith(core, expect.any(String), "clipboard:has-files", null);
  });

  it.each(["text/plain", "text/rtf"])("preserves the no-media fallback for %s without Finder files", async (type) => {
    invokeLegacyMain.mockResolvedValue({ ok: true, data: false });
    const image = new Blob([], { type: "image/png" });
    expect(await pastedMedia(paste([type, "Files"], [image]))).toEqual({ paths: [], images: [] });
    expect(invokeLegacyMain).toHaveBeenCalledExactlyOnceWith(core, expect.any(String), "clipboard:has-files", null);
  });

  it("leaves editor paste available on an empty or failed native check", async () => {
    invokeLegacyMain.mockResolvedValueOnce({ ok: true, data: false }).mockRejectedValueOnce(new Error("Unavailable"));
    expect(hasMedia(await pastedMedia(paste([])))).toBe(false);
    expect(hasMedia(await pastedMedia(paste([])))).toBe(false);
  });

  it("offers the menu without reading until selected and avoids the web clipboard for Finder files", async () => {
    expect(clipboardHasMedia()).toBe(true);
    expect(invokeLegacyMain).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    invokeLegacyMain.mockResolvedValue({ ok: true, data: true });
    expect(await readClipboardMedia()).toMatchObject({ legacyFiles: true });
    expect(read).not.toHaveBeenCalled();
  });

  it("reads pictures on explicit menu paste and skips items with text", async () => {
    invokeLegacyMain.mockResolvedValue({ ok: true, data: false });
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
    invokeLegacyMain.mockResolvedValue({ ok: true, data: [] });
    await expect(importLegacyClipboard()).resolves.toEqual([]);
    expect(invokeLegacyMain).toHaveBeenCalledExactlyOnceWith(core, expect.any(String), "clipboard:import", null);
  });

  it("rejects a malformed native import reply", async () => {
    invokeLegacyMain.mockResolvedValue({ ok: true, data: null });
    await expect(importLegacyClipboard()).rejects.toThrow("Invalid native clipboard import reply");
  });
});

it("continues to prefer Electron's file paths and skips Legacy IPC", () => {
  isLegacyDesktop.mockReturnValue(false);
  vi.stubGlobal("window", { desktop: { getPathForFile: () => "/media/Finder.png" } });
  const image = new Blob([], { type: "image/png" });
  expect(pastedMedia(paste(["Files"], [image]))).toEqual({ paths: ["/media/Finder.png"], images: [] });
  expect(invokeLegacyMain).not.toHaveBeenCalled();
});
