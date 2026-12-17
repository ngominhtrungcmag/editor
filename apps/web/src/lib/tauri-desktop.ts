/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { MAIN_CHANNELS, MAIN_WIRE } from "@desktop/main-channels";
import { DAPI_WIRE } from "@diffusionstudio/dapi";
import { toast } from "somoto";
import { settleTauriOperations, tauriProjectBusy } from "@/projects/pending";
import type { MainReply, MainRequest, ProjectInfo } from "@desktop/main-channels";

declare global {
  interface WindowEventMap {
    "tauri-reload-requested": Event;
    "tauri-edit-history": CustomEvent<"undo" | "redo">;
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
let projectRevision = 0;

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

export const tauriCutoverBuild = import.meta.env.VITE_TAURI_ELECTRON_CUTOVER === "true";

type ProjectChannels = {
  "migration:recent": [undefined, import("./db").RecentImport[] | null];
  "migration:recent-ack": [undefined, null];
  "dapi:open": [[string, string], null];
  "projects:create": [undefined, ProjectInfo];
  "projects:pick-folder": [undefined, ProjectInfo | null];
  "projects:clear-chat-history": [TauriRecentProject, { removed: string[]; failed: number } | null];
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
  if (result.ok && (channel === MAIN_CHANNELS.PROJECTS_SAVE || channel === MAIN_CHANNELS.PROJECTS_MOVE
    || channel === "projects:switch")) projectRevision++;
  return result;
}

export async function beginTauriCallback(flow: "auth" | "checkout"): Promise<string> {
  const core = window.__TAURI__?.core;
  if (!isTauriDesktop() || !core) throw new Error("Desktop callback is unavailable.");
  const reply = await invokeTauriMain(core, crypto.randomUUID(), `${flow}:tauri-begin`, null);
  if (!reply.ok) throw new Error(reply.error);
  const redirect = (reply.data as { redirectTo?: unknown } | null)?.redirectTo;
  if (typeof redirect !== "string") throw new Error("Desktop callback is unavailable.");
  return redirect;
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

type FinderTarget = "project" | "chat";
type StageGuard = (region: Element, x: number, y: number) => () => boolean;
type FinderCopy = { name: string; path: string };
type FinderDrop = {
  target: FinderTarget;
  bindStage(guard: StageGuard): void;
  copy(chatIsCurrent?: () => boolean): Promise<FinderCopy[]>;
  verify(): void;
  beginRegistration(): void;
};
const finderFiles = new WeakMap<File, { drop: FinderDrop; index: number }>();
const finderProjectPaths = new WeakMap<File, string>();
const finderEvents = new WeakMap<DragEvent, FinderDrop>();

export function finderProjectFile(file: File) {
  const entry = finderFiles.get(file);
  if (entry?.drop.target === "project") {
    finderFiles.delete(file);
    return {
      file: entry.drop.copy().then((files) => {
        if (!files.length) throw new Error("Finder import was cancelled.");
        return files[entry.index];
      }),
      beginRegistration: entry.drop.beginRegistration,
      verify: entry.drop.verify,
    };
  }
}

export function finderChatFiles(event: DragEvent, chatIsCurrent: () => boolean) {
  const drop = finderEvents.get(event);
  if (drop?.target === "chat") return { files: drop.copy(chatIsCurrent), verify: drop.verify };
}

export function bindFinderStage(event: DragEvent, guard: StageGuard): boolean {
  const drop = finderEvents.get(event);
  if (!drop) return false;
  drop.bindStage(guard);
  return true;
}

function finderRegion(hit: Element): { region: Element; target: FinderTarget; stage?: true } | undefined {
  if (hit.closest("[inert]")) return;
  for (let region: Element | null = hit; region; region = region.parentElement) {
    if (region.querySelector(':scope > textarea[data-chat-composer], :scope > .grid > textarea[aria-label="Describe the edit you want"]')) {
      return { region, target: "chat" };
    }
    if (region.matches("[data-finder-assets]")) {
      return { region, target: "project" };
    }
    if (region.matches("[data-finder-stage]")) {
      return { region, target: "project", stage: true };
    }
  }
}

function finderDropListener(core: NonNullable<Window["__TAURI__"]>["core"]) {
  let current: { id: string; document: string } | undefined;
  return (data: unknown) => {
    const offer = data as { document?: unknown; id?: unknown; x?: unknown; y?: unknown; names?: unknown } | null;
    if (!offer || !documentToken || offer.document !== documentToken || typeof offer.id !== "string"
      || typeof offer.x !== "number" || !Number.isFinite(offer.x)
      || typeof offer.y !== "number" || !Number.isFinite(offer.y)) return;
    const { id, x, y, names } = offer;
    if (current?.id === id && current.document === documentToken) return;
    const received = current = { id, document: documentToken };
    const hit = document.elementFromPoint(x, y);
    const destination = hit && finderRegion(hit);
    if (!hit || !destination || tauriProjectBusy()) return;
    const { region, target, stage } = destination;
    if (Array.isArray(names) && !names.length) return;
    if (!Array.isArray(names) || names.length > 8
      || !names.every((name): name is string => typeof name === "string" && !!name && name.length <= 255)) {
      toast.error("Drop up to eight supported media files from Finder");
      return;
    }

    const url = location.href;
    const project = projectRevision;
    let removed = false;
    let copying = false;
    let requested = false;
    let saved = false;
    const cancel = () => {
      if (documentToken === received.document) {
        void invokeTauriMain(core, crypto.randomUUID(), "finder-drop:cancel", { id }).catch(() => {});
      }
    };
    const checkRemoved = (records: MutationRecord[]) => {
      if (removed || !records.some((record) => Array.from(record.removedNodes)
        .some((node) => node.contains(region)))) return;
      removed = true;
      if (requested && !saved) cancel();
    };
    const observer = new MutationObserver(checkRemoved);
    observer.observe(document, { childList: true, subtree: true });
    let destinationIsCurrent: (() => boolean) | undefined;
    let registering = false;
    const projectFiles: File[] = [];
    let copied: Promise<FinderCopy[]> | undefined;
    const drop: FinderDrop = {
      target,
      verify() {
        const stale = () => new Error(saved
          ? "The Finder drop destination changed. Copies already saved remain on disk."
          : "The Finder drop destination changed.");
        if (current !== received || documentToken !== received.document || location.href !== url || projectRevision !== project) {
          throw stale();
        }
        checkRemoved(observer.takeRecords());
        if (removed || !region.isConnected
          || destinationIsCurrent?.() === false) throw stale();
        const busy = tauriProjectBusy();
        if (busy && !copying && !saved) throw stale();
        // The watcher can make the editor inert, and registration can change its hit elements.
        if (!busy && !registering) {
          const atPoint = document.elementFromPoint(x, y);
          const live = atPoint && finderRegion(atPoint);
          if (!live || live.region !== region || live.stage !== stage) throw stale();
        }
      },
      beginRegistration() {
        drop.verify();
        registering = true;
      },
      bindStage(guard) {
        if (stage) destinationIsCurrent = guard(region, x, y);
      },
      copy(chatIsCurrent) {
        return copied ??= (async () => {
          if (stage && !destinationIsCurrent) throw new Error("The Finder drop stage is unavailable.");
          if (chatIsCurrent) destinationIsCurrent = chatIsCurrent;
          const data = { id, target };
          drop.verify();
          requested = true;
          const confirmation = await invokeTauriMain(core, crypto.randomUUID(), "finder-drop:confirm", data);
          if (!confirmation.ok) {
            drop.verify();
            throw new Error(confirmation.error);
          }
          if (confirmation.data === false) return [];
          if (confirmation.data !== true) throw new Error("Invalid Finder confirmation reply.");
          drop.verify();
          copying = true;
          const reply = await invokeTauriMain(core, crypto.randomUUID(), "finder-drop:copy", data);
          copying = false;
          if (!reply.ok) {
            checkRemoved(observer.takeRecords());
            if (removed) drop.verify();
            throw new Error(reply.error);
          }
          saved = true;
          drop.verify();
          const files = reply.data as FinderCopy[] | null;
          if (!Array.isArray(files) || files.length !== names.length || files.some((file, index) =>
            file?.name !== names[index] || typeof file.path !== "string" || !file.path.startsWith("/"))) {
            throw new Error("Invalid Finder import reply.");
          }
          projectFiles.forEach((file, index) => finderProjectPaths.set(file, files[index].path));
          return files;
        })().catch((error) => {
          if (!saved && !removed) cancel();
          throw error;
        }).finally(() => {
          copying = false;
          checkRemoved(observer.takeRecords());
          observer.disconnect();
        });
      },
    };

    // The existing handlers capture the stage position or Assets folder before
    // the first await. These files only identify the native copy operation.
    const event = new DragEvent("drop", { bubbles: true, cancelable: true, clientX: x, clientY: y });
    if (target === "project") {
      const items = names.map((name, index) => {
        const file = new File([], name);
        projectFiles.push(file);
        finderFiles.set(file, { drop, index });
        return { kind: "file", getAsFile: () => file };
      });
      Object.defineProperty(event, "dataTransfer", { value: { items, types: ["Files"], getData: () => "" } });
    }
    finderEvents.set(event, drop);
    hit.dispatchEvent(event);
    queueMicrotask(() => { if (!copied) observer.disconnect(); });
  };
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
    let progressPending = false;
    const progress = id === null || !window.__orbitalWindowUi ? undefined : setInterval(() => {
      if (progressPending) return;
      progressPending = true;
      void invokeTauriMain(core, crypto.randomUUID(), "window:close-progress", { id })
        .catch(() => {})
        .finally(() => { progressPending = false; });
    }, 5_000);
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
      clearInterval(progress);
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
    getPathForFile: (file) => finderProjectPaths.get(file) ?? "",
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
    const receiveFinderDrop = platform === "darwin" ? finderDropListener(core) : undefined;
    await event.listen(MAIN_WIRE.EVENT, ({ payload }) => {
      if (!payload || typeof payload !== "object" || !("data" in payload)
        || !("channel" in payload) || typeof payload.channel !== "string") return;
      if (payload.channel === "finder-drop:offer") {
        receiveFinderDrop?.(payload.data);
        return;
      }
      if (payload.channel === "window:close-requested") {
        const id = payload.data === null ? null : (payload.data as { id?: unknown })?.id;
        if (id === null || typeof id === "string") {
          void prepareToClose(id).catch(() => console.error("Tauri desktop close readiness could not be reported"));
        }
      }
      if (payload.channel === "window:reload-requested" && payload.data === null) {
        window.dispatchEvent(new Event("tauri-reload-requested"));
      }
      if (payload.channel === "window:edit-history") {
        if (!window.__orbitalWindowUi || (payload.data !== "undo" && payload.data !== "redo")) return;
        const action = new CustomEvent("tauri-edit-history", { detail: payload.data, cancelable: true });
        if (window.dispatchEvent(action)) document.execCommand(payload.data);
        return;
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
