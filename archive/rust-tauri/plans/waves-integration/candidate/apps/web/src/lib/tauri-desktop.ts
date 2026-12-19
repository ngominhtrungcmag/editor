/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { MAIN_CHANNELS, MAIN_WIRE } from "@desktop/main-channels";
import { DAPI_WIRE } from "@diffusionstudio/dapi";
import { settleTauriOperations } from "@/projects/pending";
import type { MainReply, MainRequest, ProjectInfo } from "@desktop/main-channels";

declare global {
  interface WindowEventMap {
    "tauri-reload-requested": Event;
    "tauri-close-requested": CustomEvent<{ waitUntil(promise: Promise<unknown>): void }>;
  }

  interface Window {
    __orbitalWindowUi?: boolean;
    __TAURI__?: {
      core: { invoke(command: string, args: Record<string, unknown>): Promise<unknown> };
      event: { listen(channel: string, handler: (event: { payload: unknown }) => void): Promise<() => void> };
    };
  }
}

let tauriWindow: Window | undefined;
let documentToken: string | undefined;

export async function awaitTauriDocument(): Promise<void> {
  const nativeWindow = window as Window & { __orbitalDocument?: string };
  const read = () => {
    documentToken = nativeWindow.__orbitalDocument;
    return !!documentToken;
  };
  if (read()) return;
  await new Promise<void>((resolve, reject) => {
    const ready = () => {
      if (!read()) return;
      clearTimeout(timer);
      window.removeEventListener("orbital-native-document", ready);
      resolve();
    };
    const timer = setTimeout(() => {
      window.removeEventListener("orbital-native-document", ready);
      reject(new Error("Native desktop document unavailable"));
    }, 20_000);
    window.addEventListener("orbital-native-document", ready);
  });
}

export type TauriRecentProject = { dir: string; id: string; legacyIdentity?: string | null };

type ProjectChannels = {
  "dapi:open": [[string, string], null];
  "projects:create": [undefined, ProjectInfo];
  "projects:pick-folder": [undefined, ProjectInfo | null];
  "projects:open-recent": [TauriRecentProject, ProjectInfo | null];
  "projects:locate": [TauriRecentProject, ProjectInfo | null];
  "projects:duplicate": [TauriRecentProject, ProjectInfo | null];
  "projects:duplicate-open": [TauriRecentProject, ProjectInfo];
  "projects:recent-from": [{ dir: string }, string | null];
  "projects:relink-complete": [{ dir: string }, null];
  "projects:switch": [{ dir: string }, null];
  "projects:switch-cancel": [undefined, null];
  "projects:current": [undefined, ProjectInfo | null];
};

export async function tauriProjectRequest<C extends keyof ProjectChannels>(
  channel: C, data: ProjectChannels[C][0],
): Promise<ProjectChannels[C][1]> {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Tauri desktop bridge unavailable");
  const reply = await invokeTauriMain(core, crypto.randomUUID(), channel, data);
  if (!reply.ok) throw new Error(reply.error);
  return reply.data as ProjectChannels[C][1];
}

export function isTauriDesktop(): boolean {
  return tauriWindow !== undefined && globalThis.window === tauriWindow;
}

export type TauriGuestDashboardView = "home" | "projects" | "drafts" | "settings" | "mcp";

export function tauriGuestDashboardView(view: string | string[] | undefined, mcpRequested = false): TauriGuestDashboardView | null {
  if (view === undefined || view === "home") return "home";
  if (view === "ai-providers") return "settings";
  if (view === "projects" || view === "drafts" || view === "settings" || (view === "mcp" && mcpRequested)) return view;
  return null;
}

export async function invokeTauriMain(
  core: NonNullable<Window["__TAURI__"]>["core"],
  id: string,
  channel: string,
  data: unknown,
): Promise<MainReply> {
  const result = await core.invoke("main_request", {
    document: documentToken,
    request: { id, channel, data: data ?? null },
  }) as MainReply | null;
  const valid = result?.ok === true ? "data" in result
    : result?.ok === false && typeof result.error === "string"
      && (result.code === undefined || typeof result.code === "string");
  if (result?.id !== id || !valid) throw new Error("Invalid Tauri desktop reply");
  return result;
}

export async function saveTauriCredential(provider: string): Promise<boolean> {
  const core = window.__TAURI__?.core;
  if (!isTauriDesktop() || !core) throw new Error("Native credential entry is unavailable");
  const reply = await invokeTauriMain(core, crypto.randomUUID(), MAIN_CHANNELS.CREDENTIALS_SAVE, { provider });
  if (!reply.ok) throw new Error(reply.error);
  return reply.data !== null;
}

export async function copyTauriMcpConfiguration(byok = false): Promise<void> {
  const core = window.__TAURI__?.core;
  if (!isTauriDesktop() || !core) throw new Error("Local MCP is unavailable");
  const reply = await invokeTauriMain(core, crypto.randomUUID(), "mcp:tauri-config", byok ? { byok: true } : null);
  if (!reply.ok || !reply.data) throw new Error("Local MCP is unavailable");
  await navigator.clipboard.writeText(JSON.stringify(reply.data, null, 2));
}

export async function installTauriDesktop(): Promise<void> {
  const tauri = window.__TAURI__;
  if (window.desktop || !tauri) return;
  const { core, event } = tauri;

  const platform = navigator.platform.startsWith("Mac") ? "darwin"
    : navigator.platform.startsWith("Win") ? "win32" : "linux";
  const responses = new Set<(payload: unknown) => void>();
  const events = new Set<(payload: unknown) => void>();
  const dapiCalls = new Set<(payload: unknown) => void>();
  const dapiCancels = new Set<(payload: unknown) => void>();

  let closing: string | null | undefined;
  async function prepareToClose(id: string | null): Promise<void> {
    if (closing === id) return;
    closing = id;
    try {
      const pending: Promise<unknown>[] = [settleTauriOperations()];
      window.dispatchEvent(new CustomEvent("tauri-close-requested", {
        detail: { waitUntil(promise: Promise<unknown>) { pending.push(promise); } },
      }));
      const results = await Promise.allSettled(pending);
      const ok = results.every((result) => result.status === "fulfilled");
      const reply = await invokeTauriMain(core, crypto.randomUUID(), "window:close-ready", id === null ? { ok } : { id, ok });
      if (!reply.ok) throw new Error("Tauri desktop rejected the close readiness reply");
    } finally {
      if (closing === id) closing = undefined;
    }
  }

  async function receiveFile(data: unknown): Promise<void> {
    const transfer = data as { id?: unknown; name?: unknown; mtime?: unknown } | null;
    if (typeof transfer?.id !== "string" || !transfer.id) throw new Error("Invalid Tauri file transfer");
    const { id, name, mtime } = transfer;
    const chunks: Blob[] = [];
    const maxChunkBytes = 1024 * 1024;
    try {
      const input = document.getElementById("__electron-file-import-input__");
      if (!(input instanceof HTMLInputElement) || input.type !== "file" || typeof name !== "string" || !name
        || typeof mtime !== "number" || !Number.isSafeInteger(mtime)) {
        throw new Error("Invalid Tauri file transfer");
      }
      while (true) {
        const reply = await invokeTauriMain(core, crypto.randomUUID(), "file:transfer-next", { id });
        if (!reply.ok) throw new Error(reply.error);
        const chunk = reply.data as { base64?: unknown; done?: unknown } | null;
        if (typeof chunk?.base64 !== "string" || typeof chunk.done !== "boolean"
          || chunk.done !== (chunk.base64.length === 0) || chunk.base64.length > 4 * Math.ceil(maxChunkBytes / 3)) {
          throw new Error("Invalid Tauri file chunk");
        }
        if (chunk.done) break;
        const decoded = atob(chunk.base64);
        if (!decoded.length || decoded.length > maxChunkBytes) throw new Error("Invalid Tauri file chunk");
        const bytes = new Uint8Array(decoded.length);
        for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
        chunks.push(new Blob([bytes]));
      }
      const files = new DataTransfer();
      if (!files.items.add(new File(chunks, name, { lastModified: mtime }))) {
        throw new Error("Could not attach the transferred file");
      }
      input.files = files.files;
    } catch (error) {
      await invokeTauriMain(core, crypto.randomUUID(), "file:transfer-cancel", { id }).catch(() => {});
      throw error;
    }
  }

  async function request({ id, channel, data }: MainRequest): Promise<void> {
    let reply: MainReply;
    try {
      reply = await invokeTauriMain(core, id, channel, data);
      if (reply.ok && channel === MAIN_CHANNELS.FILE_TRANSFER) {
        await receiveFile(reply.data);
        reply = { id, ok: true, data: undefined };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : typeof error === "string" ? error : "Tauri desktop request failed";
      reply = { id, ok: false, error: message };
    }
    for (const listener of responses) listener(reply);
  }

  window.desktop = {
    platform,
    getPathForFile: () => "",
    send(channel, payload) {
      if (channel === DAPI_WIRE.REPLY || channel === "dapi:ready") {
        void invokeTauriMain(core, crypto.randomUUID(), channel, payload).catch(() => {});
        return;
      }
      if (channel !== MAIN_WIRE.REQUEST || !payload || typeof payload !== "object") return;
      const envelope = payload as MainRequest;
      if (typeof envelope.id === "string" && typeof envelope.channel === "string") void request(envelope);
    },
    on(channel, listener) {
      const listeners = channel === MAIN_WIRE.RESPONSE ? responses : channel === MAIN_WIRE.EVENT ? events
        : channel === DAPI_WIRE.CALL ? dapiCalls : channel === DAPI_WIRE.CANCEL ? dapiCancels : null;
      listeners?.add(listener);
      return () => { listeners?.delete(listener); };
    },
  };
  tauriWindow = window;

  try {
    await event.listen(MAIN_WIRE.EVENT, ({ payload }) => {
      if (!payload || typeof payload !== "object" || !("data" in payload)
        || !("channel" in payload) || typeof payload.channel !== "string") return;
      if (payload.channel === "window:close-requested") {
        const id = payload.data === null ? null : (payload.data as { id?: unknown })?.id;
        if (id === null || typeof id === "string") {
          void prepareToClose(id).catch(() => console.error("Tauri desktop close readiness could not be reported"));
        }
      }
      if (payload.channel === "window:reload-requested" && payload.data === null) {
        window.dispatchEvent(new Event("tauri-reload-requested"));
      }
      if (payload.channel === DAPI_WIRE.CALL || payload.channel === DAPI_WIRE.CANCEL) {
        if (payload.channel === DAPI_WIRE.CALL && (!("document" in payload) || payload.document !== documentToken)) return;
        const listeners = payload.channel === DAPI_WIRE.CALL ? dapiCalls : dapiCancels;
        for (const listener of listeners) listener(payload.data);
        return;
      }
      for (const listener of events) listener(payload);
    });
    if (window.__orbitalWindowUi) {
      const reply = await invokeTauriMain(core, crypto.randomUUID(), "window:ui-ready", null);
      if (!reply.ok) console.error("Tauri desktop window readiness could not be reported");
    }
  } catch {
    console.error("Tauri desktop events could not be registered");
  }
}
