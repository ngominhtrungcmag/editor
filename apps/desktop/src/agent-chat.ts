/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { app, utilityProcess } from "electron";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { dapiBinary } from "./mcp-install";
import type { ModelRef } from "@orbital/agent-chat";
import type { ReviewOutcome, ReviewRequest, Usage } from "@orbital/dapi";

import type { UtilityProcess } from "electron";

type AgentChatOptions = { dataDir: string; mcpUrl: string | null; instructions: string; version: string };

const DEV_ORIGIN = "http://localhost:5173";
const RESTART_DELAYS_MS = [1000, 2000, 5000, 10_000];
const STOP_GRACE_MS = 3000;
// How long an ask for the endpoint waits for a host it had to start.
const START_WAIT_MS = 10_000;

let child: UtilityProcess | null = null;
let endpoint: { url: string } | null = null;
let options: AgentChatOptions | null = null;
let token = "";
let restarts = 0;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let stopped = false;

const waiting = new Set<() => void>();
const reviews = new Map<string, { update(usage: Usage): void; resolve(value: ReviewOutcome): void; reject(error: Error): void; cancel(): void; signal: AbortSignal }>();

function editorCli(): string | undefined {
  const bundled = dapiBinary();
  if (bundled) return bundled;
  const installed = "/Applications/Orbital Studio.app/Contents/Resources/cli/bin/dapi";
  return !app.isPackaged && process.platform === "darwin" && existsSync(installed) ? installed : undefined;
}

function spawn(): void {
  if (!options || stopped) return;
  const path = join(app.getAppPath(), "dist", "agent-host.mjs");
  const proc = utilityProcess.fork(path, [], { serviceName: "Agent Chat", stdio: "inherit" });
  child = proc;

  proc.on("spawn", () => {
    proc.postMessage({
      type: "start",
      config: {
        token,
        dataDir: options!.dataDir,
        mcp: options!.mcpUrl ? { name: "diffusion", url: options!.mcpUrl, cli: editorCli() } : null,
        instructions: options!.instructions,
        version: options!.version,
        allowedOrigins: app.isPackaged ? ["file://", "null"] : ["file://", "null", DEV_ORIGIN],
      },
    });
  });

  proc.on("message", (message: { type?: string; url?: string; message?: string; id?: string; outcome?: ReviewOutcome; usage?: Usage; error?: string }) => {
    if (message?.type === "listening" && typeof message.url === "string") {
      endpoint = { url: message.url };
      restarts = 0;
      for (const wake of [...waiting]) {
        wake();
      }
      console.log(`[agent-chat] host listening at ${message.url.replace(/token=.*$/, "token=…")}`);
    } else if (message?.type === "reviewUsage" && message.id && message.usage) {
      reviews.get(message.id)?.update(message.usage);
    } else if (message?.type === "reviewResult" && message.id) {
      const pending = reviews.get(message.id);
      if (!pending) return;
      reviews.delete(message.id);
      pending.signal.removeEventListener("abort", pending.cancel);
      if (message.outcome) pending.resolve(message.outcome);
      else pending.reject(new Error(message.error ?? "Review host failed"));
    } else if (message?.type === "error") {
      console.error(`[agent-chat] host failed to start: ${message.message}`);
    }
  });

  proc.on("exit", (code) => {
    if (child !== proc) return;
    child = null;
    endpoint = null;
    for (const pending of reviews.values()) {
      pending.signal.removeEventListener("abort", pending.cancel);
      pending.reject(new Error(`Agent host exited (${code ?? "unknown"})`));
    }
    reviews.clear();
    if (stopped) return;
    const delay = RESTART_DELAYS_MS[Math.min(restarts, RESTART_DELAYS_MS.length - 1)]!;
    restarts += 1;
    console.error(`[agent-chat] host exited (${code}); restarting in ${delay} ms`);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      spawn();
    }, delay);
  });
}

export async function agentChatReview(request: ReviewRequest, setting: ModelRef | undefined, signal: AbortSignal): Promise<ReviewOutcome> {
  // The host's own limit is 300 s; this one is for a host that hangs.
  const deadline = AbortSignal.timeout(310_000);
  const combined = AbortSignal.any([signal, deadline]);
  const running = await agentChatEndpoint();
  if (!running || !child) return { status: "failed", reason: "unavailable", message: "Agent host is unavailable" };
  if (combined.aborted) return { status: "failed", reason: signal.aborted ? "canceled" : "timeout", message: "The review ended before it started" };
  const id = randomBytes(16).toString("hex");
  return new Promise<ReviewOutcome>((resolve) => {
    let latest: Usage | undefined;
    const reject = (error: Error) => resolve({ status: "failed", reason: signal.aborted ? "canceled" : deadline.aborted ? "timeout" : "unavailable", message: error.message, ...(latest ? { usage: { ...latest, partial: true } } : {}) });
    const cancel = () => { child?.postMessage({ type: "reviewCancel", id }); reviews.delete(id); reject(new Error(deadline.aborted ? "Review timed out" : "Review canceled")); };
    reviews.set(id, { update: usage => { latest = usage; }, resolve, reject, cancel, signal: combined });
    combined.addEventListener("abort", cancel, { once: true });
    try {
      child!.postMessage({ type: "review", id, request, setting });
    } catch (error) {
      combined.removeEventListener("abort", cancel);
      reviews.delete(id);
      reject(error as Error);
    }
  });
}

/** Generates the token; the host is forked when it is first needed. Call once, after `whenReady`. */
export function configureAgentChat(next: AgentChatOptions): void {
  options = next;
  token = randomBytes(32).toString("base64url");
  stopped = false;
  restarts = 0;
}

/** Where the host is listening, starting it when it is not running; null when it does not come up in time. */
export function agentChatEndpoint(): Promise<{ url: string } | null> {
  if (endpoint || stopped || !options) {
    return Promise.resolve(endpoint);
  }
  // Not running and not about to restart: this is the first ask.
  if (!child && !restartTimer) {
    spawn();
  }

  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      waiting.delete(wake);
      resolve(endpoint);
    };
    const timer = setTimeout(wake, START_WAIT_MS);
    waiting.add(wake);
  });
}

/** Best effort: a host that does not come up leaves the chats behind. They aren't trashed with the folder. */
export async function deleteProjectChats(projectId: string): Promise<void> {
  if (!projectId) return;
  const running = await agentChatEndpoint();

  if (running) {
    child?.postMessage({ type: "deleteProject", projectId });
  }
}

/** Asks the host to stop (it kills its harness trees), then kills it after a grace period. */
export function stopAgentChat(): void {
  stopped = true;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  const proc = child;
  child = null;
  endpoint = null;
  if (!proc) return;
  try {
    proc.postMessage({ type: "stop" });
  } catch {
    // Already gone.
  }
  const timer = setTimeout(() => proc.kill(), STOP_GRACE_MS);
  proc.once("exit", () => clearTimeout(timer));
}
