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

it("routes only Undo and Redo and falls back to WebKit text history when unclaimed", async () => {
  const { emit, invoke } = await setup(true);
  invoke.mockClear();
  const execCommand = vi.fn();
  vi.stubGlobal("document", { execCommand });
  const history = vi.fn((event: WindowEventMap["tauri-edit-history"]) => event.preventDefault());
  window.addEventListener("tauri-edit-history", history);
  for (const data of [null, "delete", { command: "undo" }]) {
    emit({ channel: "window:edit-history", data });
  }
  expect(history).not.toHaveBeenCalled();
  expect(execCommand).not.toHaveBeenCalled();

  emit({ channel: "window:edit-history", data: "undo" });
  expect(history).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: "undo" }));
  expect(execCommand).not.toHaveBeenCalled();
  window.removeEventListener("tauri-edit-history", history);
  emit({ channel: "window:edit-history", data: "redo" });
  expect(execCommand).toHaveBeenCalledExactlyOnceWith("redo");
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

it.each(["resolves", "rejects"])("resumes Quit heartbeats after a progress request %s", async (outcome) => {
  const { invoke, emit } = await setup(true);
  const drain = Promise.withResolvers<void>();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  invoke.mockClear();
  invoke.mockImplementationOnce(async (_command, { request }) => {
    await first.promise;
    return { id: request.id, ok: true, data: null };
  }).mockImplementationOnce(async (_command, { request }) => {
    await second.promise;
    return { id: request.id, ok: true, data: null };
  });
  window.addEventListener("tauri-close-requested", (event) => event.detail.waitUntil(drain.promise));

  vi.useFakeTimers();
  try {
    const id = crypto.randomUUID();
    const progress = { id: expect.any(String), channel: "window:close-progress", data: { id } };
    emit({ channel: "window:close-requested", data: { id } });
    await vi.advanceTimersByTimeAsync(210_000);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("main_request", { request: progress });

    if (outcome === "resolves") first.resolve();
    else first.reject(new Error("IPC unavailable"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenLastCalledWith("main_request", { request: progress });

    drain.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(invoke).toHaveBeenLastCalledWith("main_request", {
      request: { id: expect.any(String), channel: "window:close-ready", data: { id, ok: true } },
    });

    second.resolve();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(invoke).toHaveBeenCalledTimes(3);
  } finally {
    drain.resolve();
    first.resolve();
    second.resolve();
    vi.useRealTimers();
  }
});

it("keeps one Quit pending through a long export and its native commit", async () => {
  const { invoke, emit } = await setup(true);
  const { withTauriExport } = await import("./tauri-export-save");
  const exportId = crypto.randomUUID();
  const render = Promise.withResolvers<void>();
  const commit = Promise.withResolvers<void>();
  const channels = () => invoke.mock.calls.map(([, { request }]) => request.channel);
  invoke.mockClear();
  invoke.mockImplementation(async (_command, { request }) => {
    if (request.channel === "export:commit") await commit.promise;
    return { id: request.id, ok: true, data: request.channel === "export:pick" ? { id: exportId } : null };
  });
  vi.useFakeTimers();
  try {
    const done = withTauriExport("video.webm", async (target) => {
      await render.promise;
      const writer = (await target.createWritable()).getWriter();
      await writer.close();
      return { type: "success" };
    });
    const id = crypto.randomUUID();
    emit({ channel: "window:close-requested", data: { id } });
    await vi.advanceTimersByTimeAsync(210_000);
    expect(channels()).toEqual(["export:pick", ...Array(42).fill("window:close-progress")]);
    for (const [, { request }] of invoke.mock.calls.slice(1)) {
      expect(request.data).toEqual({ id });
    }
    render.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(channels().at(-1)).toBe("export:commit");

    commit.resolve();
    await done;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(invoke).toHaveBeenCalledTimes(45);
    expect(invoke).toHaveBeenLastCalledWith("main_request", {
      request: { id: expect.any(String), channel: "window:close-ready", data: { id, ok: true } },
    });
  } finally {
    render.resolve();
    commit.resolve();
    vi.useRealTimers();
  }
});

it("registers window event listeners before requesting quit replay", async () => {
  const { invoke, listen } = await setup(true);
  expect(listen).toHaveBeenCalledBefore(invoke);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("main_request", {
    request: { id: expect.any(String), channel: "window:ui-ready", data: null },
  });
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

it.each([
  ["assets", "ok"], ["stage", "ok"], ["chat", "ok"], ["assets", "deny"],
  ["stage", "replace"], ["chat", "switch"], ["stage", "busy"], ["stage", "abort"],
  ["stage", "register"], ["stage", "between"], ["stage", "unmount"],
  ["stage", "canvas-ok"], ["stage", "canvas-second-probe"],
  ["stage", "overlay-ok"], ["stage", "overlay-second-probe"],
] as const)("routes Finder drops to %s (%s)", async (zone, action) => {
  const { desktop, invoke, emit } = await setup();
  const { withTauriProjectTransition } = await import("@/projects/pending");
  const { AssetLibrary } = await import("@diffusionstudio/assets");
  Object.assign(window, { __orbitalDocument: "finder" });
  await desktop.awaitTauriDocument();

  const dispatchEvent = vi.fn();
  const region = {
    parentElement: null,
    isConnected: true,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    closest: () => null,
    querySelector: (selector: string) => zone === "chat" && selector.includes("data-chat-composer"),
    matches: (selector: string) => selector === `[data-finder-${zone}]`,
  };
  const hit = { ...region, parentElement: region, querySelector: () => false, matches: () => false, dispatchEvent };
  const point = vi.fn<() => typeof hit | null>(() => hit);
  let removed!: (records: MutationRecord[]) => void;
  vi.stubGlobal("document", { elementFromPoint: point });
  vi.stubGlobal("location", { href: "/editor" });
  vi.stubGlobal("DragEvent", class {
    constructor(_: string, init: DragEventInit) { Object.assign(this, init); }
  });
  vi.stubGlobal("MutationObserver", class {
    constructor(callback: typeof removed) { removed = callback; }
    observe() {}
    disconnect() {}
    takeRecords() { return []; }
  });
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1, close() {} }));

  const approval = Promise.withResolvers<boolean>();
  const idle = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const copies = ["a.png", "b.png"].map(name => ({ name, path: `/project/assets/${name}` }));
  const target = zone === "chat" ? "chat" : "project";
  let current = true;
  let transition: Promise<void> | undefined;
  let done!: Promise<unknown>;
  const stage = vi.fn(() => () => current);
  const placed: string[] = [];
  const overlay = action.startsWith("overlay-");
  const populated = action.startsWith("canvas-");
  const secondProbe = Promise.withResolvers<void>();
  const resumeProbe = Promise.withResolvers<void>();
  const Root = Symbol("Root");
  const Library = Symbol("Library");
  const root = {};
  const createdScene = { isAlive: () => true };
  const otherScene = { isAlive: () => true };
  let activeScene: typeof createdScene | null = null;
  let revision = 0;
  let overlayConnected = true;
  const createScene = vi.fn(() => {
    revision++;
    overlayConnected = false;
    return activeScene = createdScene;
  });
  const insertAsset = vi.fn((_world, asset: { source: string }, { parent }) => {
    expect(parent).toBe(createdScene);
    placed.push(asset.source);
    return {};
  });
  const read = vi.fn(async (source: string) => {
    await Promise.resolve();
    if (source === copies[1].path && populated) {
      secondProbe.resolve();
      await resumeProbe.promise;
    }
    if (source === copies[1].path && zone === "stage" && !populated) {
      expect(placed).toEqual([overlay ? "assets/a.png" : copies[0].path]);
      expect(library.assets().map(asset => asset.source)).toEqual(placed);
      if (action === "overlay-second-probe") {
        revision++;
        activeScene = otherScene;
      }
    }
    if (action === "register") current = false;
    if (action === "unmount") region.isConnected = false;
    return new File([source], source, { type: "image/png" });
  });
  const overlayMocks = [
    "@/projects/host", "@/lib/electron-file-handle", "@diffusionstudio/runtime", "@/engine/new-scene",
    "@/engine/insert-asset", "@/engine/timeline/media", "@/engine/timeline/peaks", "somoto",
  ];
  const toastError = vi.fn();
  if (overlay || populated) {
    vi.doMock("@/projects/host", () => ({ isTauriDesktop: () => true }));
    vi.doMock("@/lib/electron-file-handle", () => ({
      ElectronFileHandle: class {
        constructor(private path: string) {}
        getFile() { return read(this.path); }
      },
    }));
    vi.doMock("@diffusionstudio/runtime", () => ({ Root, Library, getActiveEntity: () => activeScene }));
    vi.doMock("@/engine/new-scene", () => ({
      createScene, hasSize: () => true, sizeOf: () => ({ width: 1, height: 1 }),
    }));
    vi.doMock("@/engine/insert-asset", () => ({ insertAsset, AUDIO_SIZE: { width: 500, height: 150 } }));
    vi.doMock("@/engine/timeline/media", () => ({}));
    vi.doMock("@/engine/timeline/peaks", () => ({}));
    vi.doMock("somoto", () => ({ toast: { error: toastError } }));
  }
  const { importFinderScene } = overlay ? await import("@/components/canvas/import-finder-scene") : {};
  const fs = overlay || populated ? (await import("@/projects/fs")).createProjectFS("/project") : {
    readManifest: async () => null,
    writeManifest: async () => {},
    list: async () => [],
    stat: async () => ({ size: 1, mtime: 0 }),
    file: read,
    write: async () => {},
    remove: async () => {},
  };
  const library = new AssetLibrary(fs);
  const canvasMocks = [
    "@diffusionstudio/koota-solid", "@/engine", "@/context/layout", "@/components/canvas/toolbar",
    "@/components/canvas/desktop-app-banner", "@/components/canvas/scene-init-overlay",
    "@/components/commands", "@/components/sidebar-left/folder-item",
  ];
  let canvasDrop: ((event: DragEvent) => Promise<void>) | undefined;
  let switchScene: (() => void) | undefined;
  let disposeCanvas: (() => void) | undefined;
  if (populated) {
    const { createWorld, trait } = await import("koota");
    const { createRoot } = await import("solid-js");
    const Active = trait();
    const Scene = trait();
    const Source = trait({ value: "" });
    const world = createWorld();
    const stageRoot = world.spawn();
    const scene = world.spawn(Scene, Active, Source({ value: "first.tsx" }));
    const other = world.spawn(Scene, Source({ value: "second.tsx" }));
    const rootTrait = trait(() => stageRoot);
    const libraryTrait = trait(() => library);
    world.add(rootTrait, libraryTrait);
    vi.doMock("@diffusionstudio/runtime", () => ({
      Active, Scene, Source, Root: rootTrait, Library: libraryTrait,
      findSceneAt: () => scene,
      screenToWorld: (_world: unknown, x: number, y: number) => ({ x, y }),
      worldToLocal: (_world: unknown, _scene: unknown, x: number, y: number) => ({ x, y }),
    }));
    vi.doMock("@diffusionstudio/koota-solid", () => ({ useWorld: () => world }));
    vi.doMock("@/engine/insert-asset", () => ({
      insertAsset: (_world: unknown, asset: { source: string }, { parent }: { parent: unknown }) => {
        expect(parent).toBe(scene);
        placed.push(asset.source);
        return {};
      },
    }));
    vi.doMock("@/engine", () => ({ CameraController: () => null, EngineCanvas: () => null }));
    vi.doMock("@/context/layout", () => ({ useLayout: () => ({ uiVisible: () => true }) }));
    vi.doMock("@/components/canvas/toolbar", () => ({ Toolbar: () => null }));
    vi.doMock("@/components/canvas/desktop-app-banner", () => ({ DesktopAppBanner: () => null }));
    vi.doMock("@/components/canvas/scene-init-overlay", () => ({ SceneInitOverlay: () => null }));
    vi.doMock("@/components/commands", () => ({ CanvasCommands: () => null, NodeContextMenu: () => null }));
    vi.doMock("@/components/sidebar-left/folder-item", () => ({ ASSET_DRAG_TYPE: "application/x-test-asset" }));
    // Vitest lowers JSX to createElement without the app's Solid renderer.
    vi.stubGlobal("React", {
      createElement: (_type: unknown, props: { "on:drop"?: typeof canvasDrop } | null) => {
        if (props?.["on:drop"]) canvasDrop = props["on:drop"];
        return null;
      },
    });
    const { Canvas } = await import("@/components/canvas/canvas");
    createRoot(dispose => {
      disposeCanvas = () => { dispose(); world.destroy(); };
      Canvas();
    });
    expect(canvasDrop).toBeTypeOf("function");
    // The pointer still hits the original scene even when another scene becomes active.
    switchScene = () => { scene.remove(Active); other.add(Active); };
  }
  invoke.mockImplementation(async (_, { request: { id, channel, data } }) => {
    if (overlay || populated) {
      if (channel === MAIN_CHANNELS.PROJECTS_FS_LIST) return { id, ok: true, data: [] };
      if (channel === MAIN_CHANNELS.PROJECTS_FS_STAT) return { id, ok: true, data: { size: 1, mtime: 0 } };
      if (channel === MAIN_CHANNELS.PROJECTS_MANIFEST_WRITE) return { id, ok: true, data: null };
    }
    if (channel === "finder-drop:cancel") {
      expect(data).toEqual({ id: "offer" });
      cancelled.resolve();
      return { id, ok: true, data: null };
    }
    expect(data).toEqual({ id: "offer", target });
    if (channel === "finder-drop:confirm") return { id, ok: true, data: await approval.promise };
    expect(channel).toBe("finder-drop:copy");
    if (action === "busy") {
      transition = withTauriProjectTransition(() => idle.promise);
      point.mockReturnValue(null);
    }
    started.resolve();
    if (action === "abort") {
      await cancelled.promise;
      return { id, ok: false, error: "expired" };
    }
    return { id, ok: true, data: copies };
  });

  dispatchEvent.mockImplementation((event: DragEvent) => {
    expect([event.clientX, event.clientY]).toEqual([40, 60]);
    if (zone === "chat") {
      const drop = desktop.finderChatFiles(event, () => current)!;
      done = drop.files.then(files => { drop.verify(); return files; });
      return;
    }
    const files = Array.from(event.dataTransfer!.items, item => item.getAsFile()!);
    expect(window.desktop!.getPathForFile(files[0])).toBe("");
    if (canvasDrop) {
      Object.assign(event, { currentTarget: region, preventDefault() {}, stopPropagation() {} });
      done = canvasDrop(event);
      return;
    }
    if (importFinderScene) {
      const world = { get: (trait: symbol) => trait === Root ? root : library } as unknown as import("koota").World;
      done = importFinderScene(event, world, library, files, () => revision, () => overlayConnected,
        { format: { width: 1920, height: 1080 } })!;
      return;
    }
    desktop.bindFinderStage(event, stage);
    done = (async () => {
      for (const file of files) {
        const entry = desktop.finderProjectFile(file)!;
        const copy = await entry.file;
        expect(window.desktop!.getPathForFile(file)).toBe(copy.path);
        entry.beginRegistration();
        const result = await library.import([copy.path], {
          beforeRegister: asset => {
            entry.verify();
            if (zone === "stage") placed.push(asset.source);
          },
        });
        if (result.failed.length) throw result.failed[0].error;
        if (action === "between") current = false;
        if (zone === "stage" && action === "ok") point.mockReturnValue(null);
      }
      return library.assets().map(asset => asset.source).sort();
    })();
  });
  const offer = { channel: "finder-drop:offer", data: { id: "offer", document: "finder", x: 40, y: 60, names: copies.map(file => file.name) } };
  emit(offer);
  emit(offer);
  expect(dispatchEvent).toHaveBeenCalledTimes(1);
  if (zone === "stage" && !overlay && !populated) expect(stage).toHaveBeenCalledExactlyOnceWith(region, 40, 60);
  if (action === "replace") point.mockReturnValue({ ...hit, parentElement: { ...region } });
  if (action === "switch") current = false;

  const success = action === "ok" || action === "busy";
  const checked = populated
    ? expect(done).resolves.toBeUndefined()
    : overlay
    ? expect(done).resolves.toHaveLength(action === "overlay-ok" ? 2 : 1)
    : success
    ? expect(done).resolves.toEqual(zone === "chat" ? copies : copies.map(file => file.path))
    : expect(done).rejects.toThrow(action === "deny" ? /cancelled/ : /destination changed/);
  approval.resolve(action !== "deny");
  if (action === "abort") {
    await started.promise;
    removed([{ removedNodes: [{ contains: (node: unknown) => node === region }] } as unknown as MutationRecord]);
  }
  try {
    if (populated) {
      await Promise.race([secondProbe.promise, done.then(() => {
        throw new Error("Canvas drop finished before the second probe");
      })]);
      expect(placed).toEqual(["assets/a.png"]);
      expect(library.assets().map(asset => asset.source)).toEqual(placed);
      if (action === "canvas-second-probe") switchScene!();
      resumeProbe.resolve();
    }
    await checked;
    if (overlay || populated) {
      expect(createScene).toHaveBeenCalledTimes(overlay ? 1 : 0);
      expect(read).toHaveBeenCalledTimes(2);
      expect(placed).toEqual(action.endsWith("-ok") ? ["assets/a.png", "assets/b.png"] : ["assets/a.png"]);
      if (action.endsWith("-second-probe")) {
        expect(toastError).toHaveBeenCalledWith("Could not import b.png", {
          description: expect.stringContaining("destination changed"),
        });
      } else {
        expect(toastError).not.toHaveBeenCalled();
      }
    } else {
      expect(library.assets()).toHaveLength(zone === "chat" ? 0 : success ? 2 : action === "between" ? 1 : 0);
    }
    if (zone === "stage") expect(placed).toEqual(library.assets().map(asset => asset.source).sort());
    if (["register", "between", "unmount"].includes(action)) expect(read).toHaveBeenCalledTimes(1);
    const channels = ["finder-drop:confirm"];
    if (success || overlay || populated || ["abort", "register", "between", "unmount"].includes(action)) channels.push("finder-drop:copy");
    if (["abort", "replace", "switch"].includes(action)) channels.push("finder-drop:cancel");
    expect(invoke.mock.calls.map(([, { request }]) => request.channel).filter(channel => channel.startsWith("finder-drop:"))).toEqual(channels);
  } finally {
    resumeProbe.resolve();
    if (populated) await Promise.allSettled([checked, done]);
    disposeCanvas?.();
    idle.resolve();
    await transition;
    await library.dispose();
    if (overlay || populated) for (const id of overlayMocks) vi.doUnmock(id);
    if (populated) for (const id of canvasMocks) vi.doUnmock(id);
  }
});
