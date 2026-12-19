/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from "vitest";
import { MAIN_CHANNELS, MAIN_WIRE } from "@desktop/main-channels";
import type { MainRequest } from "@desktop/main-channels";
import { installTauriDesktop, isTauriDesktop, tauriGuestDashboardView } from "./tauri-desktop";

async function setup(windowUi = false) {
  let notify: (event: { payload: unknown }) => void = () => {};
  const invoke = vi.fn<(command: string, args: { request: Omit<MainRequest, "channel"> & { channel: string } }) => Promise<unknown>>();
  if (windowUi) {
    invoke.mockImplementation(async (_command, { request }) => ({ id: request.id, ok: true, data: null }));
  }
  const listen = vi.fn(async (_channel: string, handler: typeof notify) => {
    notify = handler;
    return () => {};
  });
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    __TAURI__: { core: { invoke }, event: { listen } },
    __orbitalWindowUi: windowUi,
  }));
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  vi.resetModules();
  const desktop = await import("./tauri-desktop");
  await desktop.installTauriDesktop();
  const { mainBridge } = await import("./ipc");
  return { desktop, mainBridge, invoke, listen, emit: (payload: unknown) => notify({ payload }) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("forwards IPC replies with nested compilation results and null request data", async () => {
  const { desktop, mainBridge, invoke } = await setup();
  const result = { ok: true, code: "exports.default = () => null" };
  invoke.mockImplementation(async (_command, { request }) => ({
    id: request.id, ok: true, data: request.channel === MAIN_CHANNELS.PROJECTS_COMPILE ? result : false,
  }));

  expect(window.desktop?.platform).toBe("darwin");
  expect(desktop.isTauriDesktop()).toBe(true);
  await expect(mainBridge.call(MAIN_CHANNELS.PROJECTS_COMPILE, { dir: "/draft" })).resolves.toEqual(result);
  await expect(mainBridge.call(MAIN_CHANNELS.WINDOW_IS_FULLSCREEN, undefined)).resolves.toBe(false);
  expect(invoke).toHaveBeenLastCalledWith("main_request", {
    request: { id: expect.any(String), channel: MAIN_CHANNELS.WINDOW_IS_FULLSCREEN, data: null },
  });
});

it("keeps using the native credential granted to this document", async () => {
  const { desktop, mainBridge, invoke } = await setup();
  const ready = desktop.awaitTauriDocument();
  Object.assign(window, { __orbitalDocument: "original" });
  window.dispatchEvent(new Event("orbital-native-document"));
  await ready;
  Object.assign(window, { __orbitalDocument: "replacement" });
  invoke.mockImplementation(async (_command, { request }) => ({ id: request.id, ok: true, data: null }));
  await mainBridge.call(MAIN_CHANNELS.WINDOW_IS_FULLSCREEN, undefined);
  expect(invoke).toHaveBeenCalledWith("main_request", expect.objectContaining({ document: "original" }));
});

it("preserves native errors and rejects transport failures and malformed replies", async () => {
  const { mainBridge, invoke } = await setup();
  invoke.mockImplementationOnce(async (_command, { request }) => ({
    id: request.id, ok: false, error: "Select the project again", code: "denied",
  })).mockRejectedValueOnce("IPC unavailable").mockResolvedValueOnce({ id: "wrong", ok: true });
  const call = () => mainBridge.call(MAIN_CHANNELS.WINDOW_IS_FULLSCREEN, undefined);

  await expect(call()).rejects.toMatchObject({ message: "Select the project again", code: "denied" });
  await expect(call()).rejects.toThrow("IPC unavailable");
  await expect(call()).rejects.toThrow("Invalid Tauri desktop reply");
});

it("forwards only desktop wire events and supports unsubscribing", async () => {
  const { mainBridge, invoke, listen, emit } = await setup();
  const handler = vi.fn();
  const raw = vi.fn();
  const remove = mainBridge.handle(MAIN_CHANNELS.PROJECTS_CHANGED, handler);
  const stop = window.desktop?.on(MAIN_WIRE.EVENT, raw);
  const data = { dir: "/draft", path: "index.tsx" };
  const envelope = { channel: MAIN_CHANNELS.PROJECTS_CHANGED, data };

  expect(listen).toHaveBeenCalledExactlyOnceWith(MAIN_WIRE.EVENT, expect.any(Function));
  emit(null);
  emit(envelope);
  expect(handler).toHaveBeenCalledExactlyOnceWith(data);
  expect(raw).toHaveBeenCalledExactlyOnceWith(envelope);
  stop?.();
  remove();
  emit(envelope);
  expect(handler).toHaveBeenCalledTimes(1);
  expect(raw).toHaveBeenCalledTimes(1);
  window.desktop?.send("other:request", { id: "test", channel: MAIN_CHANNELS.PROJECTS_CHANGED });
  expect(invoke).not.toHaveBeenCalled();
});

it.each([true, false])("waits for all close work before reporting ok=%s", async (ok) => {
  const { invoke, emit } = await setup();
  invoke.mockImplementation(async (_command, { request }) => ({ id: request.id, ok: true, data: null }));
  const first = Promise.withResolvers<void>();
  const last = Promise.withResolvers<void>();
  const listener = vi.fn((event: WindowEventMap["tauri-close-requested"]) => {
    event.detail.waitUntil(first.promise);
    event.detail.waitUntil(last.promise);
  });
  window.addEventListener("tauri-close-requested", listener);

  const id = crypto.randomUUID();
  const request = { channel: "window:close-requested", data: { id } };
  emit(request);
  emit(request);
  expect(listener).toHaveBeenCalledTimes(1);
  if (ok) first.resolve();
  else first.reject(new Error("Edits could not be saved"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(invoke).not.toHaveBeenCalled();

  last.resolve();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith("main_request", {
    request: { id: expect.any(String), channel: "window:close-ready", data: { id, ok } },
  }));
});

it("waits for tracked work when quitting without a mounted project drain", async () => {
  const { invoke, emit } = await setup();
  const { trackTauriOperation } = await import("@/projects/pending");
  invoke.mockImplementation(async (_command, { request }) => ({ id: request.id, ok: true, data: null }));
  const task = Promise.withResolvers<void>();
  const done = trackTauriOperation(() => task.promise);
  const id = crypto.randomUUID();
  emit({ channel: "window:close-requested", data: { id } });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(invoke).not.toHaveBeenCalled();
  task.resolve();
  await done;
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith("main_request", {
    request: { id: expect.any(String), channel: "window:close-ready", data: { id, ok: true } },
  }));
});

it("registers window event listeners before requesting quit replay", async () => {
  const { invoke, listen } = await setup(true);
  expect(listen).toHaveBeenCalledBefore(invoke);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("main_request", {
    request: { id: expect.any(String), channel: "window:ui-ready", data: null },
  });
});

it("forwards native reload to the renderer drain entry point", async () => {
  const { emit } = await setup();
  const reload = vi.fn();
  window.addEventListener("tauri-reload-requested", reload);
  emit({ channel: "window:reload-requested", data: {} });
  emit({ channel: "window:reload-requested", data: null });
  expect(reload).toHaveBeenCalledOnce();
});

it.each(["native", "transport"])("handles a %s failure when reporting close readiness", async (failure) => {
  const { invoke, emit } = await setup();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  invoke.mockImplementation(async (_command, { request }) => {
    if (failure === "transport") throw new Error("IPC unavailable");
    return { id: request.id, ok: false, error: "Close request expired" };
  });

  emit({ channel: "window:close-requested", data: null });
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("main_request", {
    request: { id: expect.any(String), channel: "window:close-ready", data: { ok: true } },
  });
});

it("preserves the Electron bridge and leaves browser startup alone", async () => {
  const electron = { send: vi.fn(), on: vi.fn(), platform: "darwin", getPathForFile: vi.fn() };
  vi.stubGlobal("window", { desktop: electron, __TAURI__: {} });
  await installTauriDesktop();
  expect(window.desktop).toBe(electron);
  expect(isTauriDesktop()).toBe(false);

  vi.stubGlobal("window", { __TAURI__: {} });
  expect(isTauriDesktop()).toBe(false);
  vi.stubGlobal("window", {});
  await installTauriDesktop();
  expect(window.desktop).toBeUndefined();
  expect(isTauriDesktop()).toBe(false);
});

it("allowlists only the local guest dashboard views", () => {
  expect(tauriGuestDashboardView(undefined)).toBe("home");
  expect(tauriGuestDashboardView("home")).toBe("home");
  expect(tauriGuestDashboardView("projects")).toBe("projects");
  expect(tauriGuestDashboardView("drafts")).toBe("drafts");
  expect(tauriGuestDashboardView("settings")).toBe("settings");
  expect(tauriGuestDashboardView("ai-providers")).toBe("settings");
  for (const view of ["", "account", "billing", "ai-credits", "agents", "mcp", "help", "preferences", "templates", ["home"], ["projects", "account"]]) {
    expect(tauriGuestDashboardView(view)).toBeNull();
  }
});

function setupFileInput() {
  class Input {
    type = "file";
    files: File[] = [];
  }
  const input = new Input();
  const lookup = vi.fn(() => input);
  vi.stubGlobal("document", { getElementById: lookup });
  vi.stubGlobal("HTMLInputElement", Input);
  vi.stubGlobal("DataTransfer", class {
    files: File[] = [];
    items = { add: (file: File) => this.files.push(file) };
  });
  return { input, lookup };
}

it("assembles one seekable file larger than 16 MiB before acknowledging the transfer", async () => {
  const { mainBridge, invoke } = await setup();
  const { input, lookup } = setupFileInput();
  const mtime = 1_765_000_000_123;
  const chunkBytes = 1024 * 1024;
  const first = Buffer.alloc(chunkBytes, 1).toString("base64");
  const rest = Buffer.alloc(chunkBytes, 2).toString("base64");
  let next = 0;
  invoke.mockImplementation(async (_command, { request }) => {
    let data: unknown;
    if (request.channel === MAIN_CHANNELS.FILE_TRANSFER) {
      data = { id: "media-transfer", name: "clip.mp4", mtime };
    } else {
      expect(request.channel).toBe("file:transfer-next");
      expect(request.data).toEqual({ id: "media-transfer" });
      expect(input.files).toHaveLength(0);
      data = next < 17 ? { base64: next === 0 ? first : rest, done: false } : { base64: "", done: true };
      next++;
    }
    return { id: request.id, ok: true, data };
  });

  await expect(mainBridge.call(MAIN_CHANNELS.FILE_TRANSFER, {
    selector: "#__electron-file-import-input__", absolutePath: "/project/library/clip.mp4",
  })).resolves.toBeUndefined();
  expect(lookup).toHaveBeenCalledWith("__electron-file-import-input__");
  expect(input.files).toHaveLength(1);
  const [file] = input.files;
  expect(file.name).toBe("clip.mp4");
  expect(file.lastModified).toBe(mtime);
  expect(file.size).toBe(17 * chunkBytes);
  expect(new Uint8Array(await file.slice(chunkBytes - 2, chunkBytes + 2).arrayBuffer()))
    .toEqual(Uint8Array.of(1, 1, 2, 2));
  expect(new Uint8Array(await file.slice(-2).arrayBuffer())).toEqual(Uint8Array.of(2, 2));
  const ids = invoke.mock.calls.map(([, { request }]) => request.id);
  expect(ids).toHaveLength(19);
  expect(new Set(ids).size).toBe(ids.length);
});

it("cancels a failed file transfer without publishing a partial file", async () => {
  const { mainBridge, invoke } = await setup();
  const { input } = setupFileInput();
  invoke.mockImplementationOnce(async (_command, { request }) => ({
    id: request.id, ok: true, data: { id: "media-transfer", name: "clip.mp4", mtime: 0 },
  })).mockImplementationOnce(async (_command, { request }) => ({
    id: request.id, ok: true, data: { base64: "", done: false },
  })).mockImplementationOnce(async (_command, { request }) => ({
    id: request.id, ok: true, data: null,
  }));

  await expect(mainBridge.call(MAIN_CHANNELS.FILE_TRANSFER, {
    selector: "#__electron-file-import-input__", absolutePath: "/project/library/clip.mp4",
  })).rejects.toThrow("Invalid Tauri file chunk");
  expect(input.files).toHaveLength(0);
  expect(invoke).toHaveBeenLastCalledWith("main_request", {
    request: { id: expect.any(String), channel: "file:transfer-cancel", data: { id: "media-transfer" } },
  });
});

it.each([undefined, "123", NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])(
  "cancels before reading chunks when the file timestamp is invalid (%s)",
  async (mtime) => {
    const { mainBridge, invoke } = await setup();
    const { input } = setupFileInput();
    invoke.mockImplementationOnce(async (_command, { request }) => ({
      id: request.id, ok: true, data: { id: "media-transfer", name: "clip.mp4", mtime },
    })).mockImplementationOnce(async (_command, { request }) => ({
      id: request.id, ok: true, data: null,
    }));

    await expect(mainBridge.call(MAIN_CHANNELS.FILE_TRANSFER, {
      selector: "#__electron-file-import-input__", absolutePath: "/project/library/clip.mp4",
    })).rejects.toThrow("Invalid Tauri file transfer");
    expect(input.files).toHaveLength(0);
    expect(invoke.mock.calls.map(([, { request }]) => request.channel))
      .toEqual([MAIN_CHANNELS.FILE_TRANSFER, "file:transfer-cancel"]);
  },
);

it("routes DAPI calls and replies only for the active Tauri document", async () => {
  const { desktop, invoke, emit } = await setup();
  Object.assign(window, { __orbitalDocument: "active" });
  await desktop.awaitTauriDocument();
  invoke.mockImplementation(async (_command, { request }) => ({ id: request.id, ok: true, data: null }));
  const handle = vi.fn();
  const cancel = vi.fn();
  window.desktop?.on("dapi:call", handle);
  window.desktop?.on("dapi:cancel", cancel);
  const data = { id: "call", tool: "context", args: {} };
  emit({ channel: "dapi:call", document: "stale", data });
  emit({ channel: "dapi:call", document: "active", data });
  emit({ channel: "dapi:cancel", data: { id: data.id } });
  expect(handle).toHaveBeenCalledExactlyOnceWith(data);
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ id: data.id });

  const reply = { id: data.id, ok: true, data: {} };
  window.desktop?.send("dapi:reply", reply);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("main_request", {
    document: "active", request: { id: expect.any(String), channel: "dapi:reply", data: reply },
  });
});

it("opens native key entry with only the provider and reports dismissal", async () => {
  const { desktop, invoke } = await setup();
  invoke.mockImplementationOnce(async (_command, { request }) => ({ id: request.id, ok: true, data: null }))
    .mockImplementationOnce(async (_command, { request }) => ({
      id: request.id, ok: true, data: { provider: "fal", enabled: true, masked: "••••••••" },
    }));
  await expect(desktop.saveTauriCredential("fal")).resolves.toBe(false);
  await expect(desktop.saveTauriCredential("fal")).resolves.toBe(true);
  for (const [command, { request }] of invoke.mock.calls) {
    expect(command).toBe("main_request");
    expect(request).toEqual({ id: expect.any(String), channel: MAIN_CHANNELS.CREDENTIALS_SAVE, data: { provider: "fal" } });
  }
});

it("routes the dashboard key test in Cloud without enabling BYOK or requiring editor readiness", async () => {
  const { desktop, mainBridge, invoke } = await setup();
  const ready = desktop.awaitTauriDocument();
  Object.assign(window, { __orbitalDocument: "cloud-dashboard" });
  window.dispatchEvent(new Event("orbital-native-document"));
  await ready;
  invoke.mockImplementation(async (_command, { request }) => ({
    id: request.id, ok: true, data: { result: "valid" },
  }));
  await expect(mainBridge.call(MAIN_CHANNELS.CREDENTIALS_TEST, { provider: "google" })).resolves.toEqual({ result: "valid" });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("main_request", {
    document: "cloud-dashboard",
    request: { id: expect.any(String), channel: "credentials:test", data: { provider: "google" } },
  });
});

it("routes chat, MCP and CLI settings through the Tauri renderer bridge", async () => {
  const { mainBridge, invoke } = await setup();
  invoke.mockImplementation(async (_command, { request }) => ({ id: request.id, ok: true, data: null }));
  await mainBridge.call(MAIN_CHANNELS.AGENT_CHAT_ENDPOINT, undefined);
  await mainBridge.call(MAIN_CHANNELS.MCP_STATUS, undefined);
  await mainBridge.call(MAIN_CHANNELS.MCP_APPLY, { add: [], remove: [] });
  await mainBridge.call(MAIN_CHANNELS.CLI_STATUS, undefined);
  await mainBridge.call(MAIN_CHANNELS.CLI_INSTALL, undefined);
  await mainBridge.call(MAIN_CHANNELS.CLI_UNINSTALL, undefined);
  expect(invoke.mock.calls.map(([, { request }]) => [request.channel, request.data])).toEqual([
    ["agent-chat:endpoint", null], ["mcp:status", null], ["mcp:apply", { add: [], remove: [] }], ["cli:status", null],
    ["cli:install", null], ["cli:uninstall", null],
  ]);
});


it("copies standard and private MCP configurations through the Tauri renderer bridge", async () => {
  const { desktop, invoke } = await setup();
  const writeText = vi.fn();
  vi.stubGlobal("navigator", { platform: "MacIntel", clipboard: { writeText } });
  const configure = (byok: boolean) => ({
    mcpServers: { diffusion: { command: "/fixture/diffusion", args: byok ? ["mcp", "--byok"] : ["mcp"] } },
  });
  invoke.mockImplementation(async (_command, { request }) => ({
    id: request.id, ok: true, data: configure(!!request.data),
  }));
  await desktop.copyTauriMcpConfiguration();
  await desktop.copyTauriMcpConfiguration(true);
  expect(invoke.mock.calls.map(([, { request }]) => [request.channel, request.data])).toEqual([
    ["mcp:tauri-config", null], ["mcp:tauri-config", { byok: true }],
  ]);
  expect(writeText.mock.calls.map(([config]) => JSON.parse(config))).toEqual([configure(false), configure(true)]);
});
