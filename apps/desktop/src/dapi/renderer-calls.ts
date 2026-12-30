/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { randomUUID } from "node:crypto";
import { ipcMain } from "electron";
import { DAPI_WIRE, DapiError } from "@orbital/dapi";

import type { BrowserWindow, WebContents } from "electron";
import type { DapiCall, DapiCancel, DapiProgress, DapiReply } from "@orbital/dapi";

type InFlight = {
  window: BrowserWindow;
  resolve(data: unknown): void;
  reject(error: Error): void;
  timer?: ReturnType<typeof setTimeout>;
  startedAt: number;
  lastPhase: string;
};

// Capture runs in the editor renderer, so its watchdog must live in main.
// Progress events only name the phase for diagnostics. Keep a hard deadline
// that cannot be extended by renderer heartbeats, and let the caller
// timeout remain the outer limit when configured by the host.
const CAPTURE_HARD_DEADLINE_MS = Number(process.env.ORBITAL_CAPTURE_HARD_DEADLINE_MS ?? 4 * 60 * 1000);
const CAPTURE_CANCEL_GRACE_MS = 2_000;

function captureDeadline(tool: string, args: unknown): number {
  if (tool === "capture") return CAPTURE_HARD_DEADLINE_MS;
  if (tool !== "production_frames" && tool !== "production_video_frames" && tool !== "production_compare") return 0;
  if (!(CAPTURE_HARD_DEADLINE_MS > 0)) return CAPTURE_HARD_DEADLINE_MS;
  const request = args as { frames?: unknown[]; track?: { from: number; to: number } | null; shots?: { start: number; end: number }[] } | null;
  const pictures = Array.isArray(request?.frames) ? request.frames.length : 0;
  const span = request?.track ? request.track.to - request.track.from : 0;
  const compared = Array.isArray(request?.shots) ? request.shots.reduce((sum, { start, end }) => sum + end - start, 0) : 0;
  const tracked = Number.isSafeInteger(span + compared) ? Math.max(0, span + compared) : 0;
  return CAPTURE_HARD_DEADLINE_MS + Math.min(20 * 60_000, tracked * 250 + pictures * 2_000);
}

/** Where renderer calls find their window. */
export type RendererHost = {
  /** The current window, created hidden when there is none; `fresh` when this call created it. */
  acquire(): { window: BrowserWindow; fresh: boolean };
  /** A window of its own for the project at `path`, not shown. */
  openWindow(path: string): BrowserWindow;
  /** Ends a window created for a project that failed to open there. */
  settleWindow(window: BrowserWindow, opened: boolean): void;
  hold(window: BrowserWindow): () => void;
  canReopen(path: string): boolean;
  /** The projects open right now, and the window each is in. */
  openProjects(): { dir: string; window: BrowserWindow }[];
  /** The window that has `path` (a project folder, or its .orbital file) open. */
  windowOf(path: string): BrowserWindow | null;
  /** The project the editor last had open, to reopen in a window created for a call. */
  lastProject(): string | null;
};

/**
 * Runs renderer tools from main: one `dapi:call` per request, answered by
 * `dapi:reply`, or `dapi:cancel` if the caller gives up. There may be no
 * window when a call arrives — it is only kept while something needs it — so
 * a call creates one, and waits for it to load and to reopen the project the
 * agent was working on. A window that reloads or dies fails the calls it was
 * answering. A call runs in the window of its session's project, and is
 * refused when that project cannot be reopened or several are open and
 * the session has not picked one.
 */
export class RendererCalls {
  private readonly host: RendererHost;
  private readonly inFlight = new Map<string, InFlight>();
  // Renderer tools in one window share one editor world and several of them allocate large
  // canvases, decoders, and capture worlds. MCP clients may issue tool calls
  // in parallel, so keep the calls themselves serialized to prevent those
  // allocations from multiplying in the renderer.
  // `ready` settles once the window has loaded, and reopened the project
  // when it was created for a call. Every call to the window waits on it.
  private readonly windows = new WeakMap<BrowserWindow, { queue: Promise<void>; ready: Promise<BrowserWindow> | null }>();
  // Pages that take calls. Sent earlier, a call is lost: the page loads well before its code runs.
  private readonly ready = new WeakSet<WebContents>();
  private readonly waiting = new Set<() => void>();

  constructor(host: RendererHost) {
    this.host = host;
  }

  start(): void {
    ipcMain.on(DAPI_WIRE.READY, ({ sender }) => {
      if (!this.ready.has(sender)) {
        const onNavigate = ({ isMainFrame, isSameDocument }: { isMainFrame: boolean; isSameDocument: boolean }) => {
          if (!isMainFrame || isSameDocument) return;
          this.ready.delete(sender);
          sender.off("did-start-navigation", onNavigate);
        };
        sender.on("did-start-navigation", onNavigate);
        this.ready.add(sender);
      }
      for (const check of [...this.waiting]) check();
    });
    ipcMain.on(DAPI_WIRE.REPLY, (_event, reply: DapiReply) => {
      const call = this.inFlight.get(reply.id);
      if (!call) return;
      call.lastPhase = "reply";
      if (reply.ok) call.resolve(reply.data);
      else call.reject(reply.error.code ? new DapiError(reply.error.code, reply.error.message, { details: reply.error.details }) : new Error(reply.error.message));
    });
    ipcMain.on(DAPI_WIRE.PROGRESS, (_event, progress: DapiProgress) => {
      const call = this.inFlight.get(progress.id);
      if (call && typeof progress.phase === "string" && progress.phase.length <= 64) call.lastPhase = progress.phase;
    });
  }

  /** `project` is the folder the caller's session works in. The call runs there or fails; without one, it runs in the only project open. */
  async call(tool: string, args: unknown, signal: AbortSignal, project: string | null = null): Promise<unknown> {
    if (signal.aborted) throw new DapiError("canceled", "The call was canceled.");
    // These two name their project themselves.
    const named = tool === "open" ? (args as { dir?: unknown }).dir : tool === "byok_import" ? (args as { projectDir?: unknown }).projectDir : undefined;
    const desired = typeof named === "string" ? named : project;
    const found = tool === "open" && typeof named === "string" ? this.windowFor(named) : this.target(desired);
    // Opening a project never takes the window another one is being worked on in.
    const added = tool === "open" && typeof named === "string" && !this.host.windowOf(named) && this.host.openProjects().some(({ window }) => window === found.window);
    const { window: target, fresh } = added ? { window: this.host.openWindow(named), fresh: true } : found;
    const release = this.host.hold(target);
    const state = this.track(target);
    const reopen = fresh && tool !== "open" ? (desired ?? this.host.lastProject()) : null;
    const run = state.queue.then(async () => {
      // If this call reserved a new window, initialize it for callers queued
      // behind it even if this caller disconnected in the meantime.
      if (signal.aborted && !reopen) throw new DapiError("canceled", "The call was canceled.");
      const window = await this.loaded(target, reopen);
      if (signal.aborted) throw new DapiError("canceled", "The call was canceled.");
      if (window.isDestroyed()) {
        throw new Error("The app window closed before replying");
      }
      // The window may have moved to another project while the call waited.
      if (tool !== "open" && desired && this.host.windowOf(desired) !== window) throw this.notOpen(desired);
      return this.send(window, tool, args, signal);
    });
    // Keep the queue usable after either a successful or failed call. The
    // caller still receives the original result or error from `run`.
    state.queue = run.then(() => undefined, () => undefined);
    if (!added) return run.finally(release);
    const settle = (dir?: string) => this.host.settleWindow(target, dir !== undefined && this.host.windowOf(dir) === target);
    return run.then(
      (result) => {
        settle((result as { dir: string }).dir);
        return result;
      },
      (error: unknown) => {
        settle();
        throw error;
      },
    ).finally(release);
  }

  private windowFor(project: string): { window: BrowserWindow; fresh: boolean } {
    const window = this.host.windowOf(project);
    return window ? { window, fresh: false } : this.host.acquire();
  }

  private target(project: string | null): { window: BrowserWindow; fresh: boolean } {
    const open = this.host.openProjects();
    if (project) {
      const window = this.host.windowOf(project);
      if (window) return { window, fresh: false };
      if (this.host.canReopen(project)) return { window: this.host.openWindow(project), fresh: true };
      if (open.length) throw this.notOpen(project);
      return this.windowFor(project);
    }
    if (open.length < 2) return open[0] ? { window: open[0].window, fresh: false } : this.host.acquire();
    throw new DapiError(
      "ambiguous",
      `Several projects are open: ${this.openDirs()}. Call \`open\` with the folder of the one you mean in this session; from a shell, run the command in that folder or pass --project <folder>.`,
    );
  }

  private notOpen(project: string): DapiError {
    return new DapiError("no-project", `${project} is not open in the editor; open now: ${this.openDirs()}. Call \`open\` with the folder you mean first.`);
  }

  private openDirs(): string {
    return this.host.openProjects().map(({ dir }) => dir).join(", ");
  }

  // Waits for the window to answer on. One created for the call gets the last
  // project reopened — unless the call is itself an `open` — before dispatch.
  private loaded(window: BrowserWindow, dir: string | null): Promise<BrowserWindow> {
    const state = this.track(window);
    // Loaded before, but it may have reloaded since.
    if (state.ready) return state.ready.then((ready) => this.listening(ready));

    const ready = this.listening(window).then(async (loadedWindow) => {
      if (dir) {
        try {
          await this.send(loadedWindow, "open", { dir, existing: true }, new AbortController().signal);
        } catch (error) {
          if (this.host.windowOf(dir) === window) this.host.settleWindow(window, false);
          throw error;
        }
      }
      return loadedWindow;
    });
    state.ready = ready;
    // A window that failed to load is not waited on again: the next call
    // finds out afresh.
    ready.catch(() => {
      if (state.ready === ready) state.ready = null;
    });
    return ready;
  }

  private send(window: BrowserWindow, tool: string, args: unknown, signal: AbortSignal): Promise<unknown> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      let settled = false;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (graceTimer) clearTimeout(graceTimer);
        const call = this.inFlight.get(id);
        if (call?.timer) clearTimeout(call.timer);
        this.inFlight.delete(id);
        signal.removeEventListener("abort", onAbort);
        fn();
      };
      const onAbort = () => {
        call.lastPhase = "cancel";
        if (!window.isDestroyed()) window.webContents.send(DAPI_WIRE.CANCEL, { id } satisfies DapiCancel);
        finish(() => reject(new DapiError("canceled", "The call was canceled.")));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      const call: InFlight = {
        window,
        resolve: (data) => finish(() => resolve(data)),
        reject: (error) => finish(() => reject(error)),
        startedAt: Date.now(),
        lastPhase: "dispatch",
      };
      const deadline = captureDeadline(tool, args);
      if (Number.isFinite(deadline) && deadline > 0) {
        call.timer = setTimeout(() => {
          const timeout = new DapiError(
            "capture-timeout",
            "Capture timed out in the renderer watchdog",
            { details: { phase: call.lastPhase, elapsedMs: Date.now() - call.startedAt, retryable: true } },
          );
          // The renderer answers our own cancel with "canceled"; the caller must see the timeout.
          call.reject = () => finish(() => reject(timeout));
          call.resolve = () => call.reject(timeout);
          if (!window.isDestroyed()) window.webContents.send(DAPI_WIRE.CANCEL, { id } satisfies DapiCancel);
          graceTimer = setTimeout(() => call.reject(timeout), CAPTURE_CANCEL_GRACE_MS);
        }, deadline);
      }
      this.inFlight.set(id, call);
      window.webContents.send(DAPI_WIRE.CALL, { id, tool, args } satisfies DapiCall);
    });
  }

  private track(window: BrowserWindow) {
    const known = this.windows.get(window);
    if (known) return known;
    const state = { queue: Promise.resolve(), ready: null as Promise<BrowserWindow> | null };
    this.windows.set(window, state);
    // Not `did-start-loading`: moving between projects inside the page raises that too.
    window.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) this.failAll(window, "The app reloaded before replying");
    });
    window.webContents.on("render-process-gone", (_event, details) => {
      const reason = details?.reason ?? "unknown";
      const exitCode = details?.exitCode ?? "unknown";
      this.failAll(window, (call) => new DapiError(
        "renderer-crashed",
        `The app's renderer exited (${reason}, exitCode=${exitCode})`,
        { details: { phase: call.lastPhase, reason, exitCode, elapsedMs: Date.now() - call.startedAt, retryable: true } },
      ));
    });
    window.on("closed", () => {
      state.ready = null;
      this.failAll(window, "The app window closed before replying");
    });
    return state;
  }

  private failAll(window: BrowserWindow, message: string | Error | ((call: InFlight) => Error)): void {
    const calls = [...this.inFlight.values()].filter((call) => call.window === window);
    for (const call of calls) {
      const error = typeof message === "function"
        ? message(call)
        : typeof message === "string" ? new Error(message) : message;
      call.reject(error);
    }
  }

  /** Resolves with the window once its page takes calls. */
  private listening(window: BrowserWindow, timeoutMs = 30000): Promise<BrowserWindow> {
    if (window.isDestroyed()) return Promise.reject(new Error("The app has no window"));
    const { webContents } = window;
    if (webContents.isCrashed()) return Promise.reject(new Error("The app's renderer crashed"));
    if (this.ready.has(webContents)) return Promise.resolve(window);

    return new Promise((resolve, reject) => {
      const settle = (run: () => void) => {
        clearTimeout(timer);
        this.waiting.delete(check);
        window.off("closed", onClosed);
        if (!window.isDestroyed()) webContents.off("did-fail-load", onFail);
        run();
      };
      const check = () => {
        if (this.ready.has(webContents)) settle(() => resolve(window));
      };
      const onFail = () => settle(() => reject(new Error("The app failed to load")));
      const onClosed = () => settle(() => reject(new Error("The app window closed before replying")));
      const timer = setTimeout(() => settle(() => reject(new Error("The app did not become ready in time"))), timeoutMs);
      this.waiting.add(check);
      webContents.on("did-fail-load", onFail);
      window.on("closed", onClosed);
    });
  }
}
