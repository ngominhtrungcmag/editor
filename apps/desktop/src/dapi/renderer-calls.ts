/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { randomUUID } from "node:crypto";
import { ipcMain } from "electron";
import { DAPI_WIRE, DapiError } from "@orbital/dapi";

import type { BrowserWindow } from "electron";
import type { DapiCall, DapiCancel, DapiProgress, DapiReply } from "@orbital/dapi";

type InFlight = {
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

/** Where renderer calls find their window. */
export type RendererHost = {
  /** The main window, created hidden when there is none; `fresh` when this call created it. */
  acquire(): { window: BrowserWindow; fresh: boolean };
  /** The project the editor last had open, to reopen in a window created for a call. */
  lastProject(): string | null;
};

/**
 * Runs renderer tools from main: one `dapi:call` per request, answered by
 * `dapi:reply`, or `dapi:cancel` if the caller gives up. There may be no
 * window when a call arrives — it is only kept while something needs it — so
 * a call creates one, and waits for it to load and to reopen the project the
 * agent was working on. A window that reloads or dies fails the calls it was
 * answering.
 */
export class RendererCalls {
  private readonly host: RendererHost;
  private readonly inFlight = new Map<string, InFlight>();
  private readonly tracked = new WeakSet<BrowserWindow>();
  // Renderer tools share one editor world and several of them allocate large
  // canvases, decoders, and capture worlds. MCP clients may issue tool calls
  // in parallel, so keep the calls themselves serialized to prevent those
  // allocations from multiplying in the renderer.
  private queue: Promise<void> = Promise.resolve();
  // Settles once the current window has loaded, and reopened the project
  // when it was created for a call. Every call waits on it.
  private ready: Promise<BrowserWindow> | null = null;

  constructor(host: RendererHost) {
    this.host = host;
  }

  start(): void {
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

  async call(tool: string, args: unknown, signal: AbortSignal): Promise<unknown> {
    const run = this.queue.then(async () => {
      if (signal.aborted) throw new DapiError("canceled", "The call was canceled.");
      const window = await this.window(tool);
      if (window.isDestroyed()) {
        throw new Error("The app window closed before replying");
      }
      return this.send(window, tool, args, signal);
    });
    // Keep the queue usable after either a successful or failed call. The
    // caller still receives the original result or error from `run`.
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  // The window to answer on. One created here is tracked, and gets the last
  // project reopened — unless the call is itself an `open` — since the calls
  // that follow assume the project the agent opened is still open. A project
  // that no longer opens is left to the call to report.
  private window(tool: string): Promise<BrowserWindow> {
    const { window, fresh } = this.host.acquire();
    // Loaded before, but it may have reloaded since.
    if (!fresh && this.ready) {
      return this.ready.then(loaded);
    }

    this.track(window);
    const dir = fresh && tool !== "open" ? this.host.lastProject() : null;
    const ready = loaded(window).then(async (loadedWindow) => {
      if (dir) {
        await this.send(loadedWindow, "open", { dir }, new AbortController().signal).catch((error: Error) =>
          console.warn(`[dapi] could not reopen ${dir}: ${error.message}`),
        );
      }
      return loadedWindow;
    });
    this.ready = ready;
    // A window that failed to load is not waited on again: the next call
    // finds out afresh.
    ready.catch(() => {
      if (this.ready === ready) this.ready = null;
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
        resolve: (data) => finish(() => resolve(data)),
        reject: (error) => finish(() => reject(error)),
        startedAt: Date.now(),
        lastPhase: "dispatch",
      };
      if (tool === "capture" && Number.isFinite(CAPTURE_HARD_DEADLINE_MS) && CAPTURE_HARD_DEADLINE_MS > 0) {
        call.timer = setTimeout(() => {
          const timeout = new DapiError(
            "capture-timeout",
            "Capture timed out in the renderer watchdog",
            { details: { phase: call.lastPhase, elapsedMs: Date.now() - call.startedAt, retryable: true } },
          );
          // The renderer answers our own cancel with "canceled"; the caller must see the timeout.
          call.reject = () => finish(() => reject(timeout));
          if (!window.isDestroyed()) window.webContents.send(DAPI_WIRE.CANCEL, { id } satisfies DapiCancel);
          graceTimer = setTimeout(() => call.reject(timeout), CAPTURE_CANCEL_GRACE_MS);
        }, CAPTURE_HARD_DEADLINE_MS);
      }
      this.inFlight.set(id, call);
      window.webContents.send(DAPI_WIRE.CALL, { id, tool, args } satisfies DapiCall);
    });
  }

  private track(window: BrowserWindow): void {
    if (this.tracked.has(window)) return;
    this.tracked.add(window);
    const fail = (why: string) => () => this.failAll(why);
    window.webContents.on("did-start-loading", fail("The app reloaded before replying"));
    window.webContents.on("render-process-gone", (_event, details) => {
      const reason = details?.reason ?? "unknown";
      const exitCode = details?.exitCode ?? "unknown";
      this.failAll((call) => new DapiError(
        "renderer-crashed",
        `The app's renderer exited (${reason}, exitCode=${exitCode})`,
        { details: { phase: call.lastPhase, reason, exitCode, elapsedMs: Date.now() - call.startedAt, retryable: true } },
      ));
    });
    window.on("closed", () => {
      this.ready = null;
      this.failAll("The app window closed before replying");
    });
  }

  private failAll(message: string | Error | ((call: InFlight) => Error)): void {
    const calls = [...this.inFlight.values()];
    for (const call of calls) {
      const error = typeof message === "function"
        ? message(call)
        : typeof message === "string" ? new Error(message) : message;
      call.reject(error);
    }
  }

}

// Resolves with the window once it has finished loading.
function loaded(window: BrowserWindow, timeoutMs = 30000): Promise<BrowserWindow> {
  if (window.isDestroyed()) return Promise.reject(new Error("The app has no window"));
  if (window.webContents.isCrashed()) return Promise.reject(new Error("The app's renderer crashed"));
  if (!window.webContents.isLoading()) return Promise.resolve(window);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("The app did not become ready in time"));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      window.webContents.off("did-finish-load", onLoad);
      window.webContents.off("did-fail-load", onFail);
    };
    const onLoad = () => {
      cleanup();
      resolve(window);
    };
    const onFail = () => {
      cleanup();
      reject(new Error("The app failed to load"));
    };
    window.webContents.on("did-finish-load", onLoad);
    window.webContents.on("did-fail-load", onFail);
  });
}
