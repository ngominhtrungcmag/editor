/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { HARNESS_LABELS } from "../protocol";
import { guardReviewChild, killTree, resolveBinary, which } from "./env";
import { imageBlocks, collectResult, newItemId, summarizeInput } from "./harness";
import type { HarnessInfo, Item, Usage } from "../protocol";
import type { HostEnv } from "./env";
import type { Harness, HarnessSession, OpenOptions, TurnOutcome } from "./harness";

type PiModel = { provider: string; id: string; name: string; input?: string[]; reasoning?: boolean };

type PiUsageEvent = { message?: { usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number } } };

/** Converts Pi's message usage to the chat protocol's usage shape. */
export function piUsage(event: PiUsageEvent): Usage | null {
  const raw = event.message?.usage;
  if (!raw) return null;
  const input = (typeof raw.input === "number" ? Math.max(0, raw.input) : 0) + (typeof raw.cacheWrite === "number" ? Math.max(0, raw.cacheWrite) : 0);
  const cached = typeof raw.cacheRead === "number" ? Math.max(0, raw.cacheRead) : 0;
  const output = typeof raw.output === "number" ? Math.max(0, raw.output) : 0;
  if (input === 0 && cached === 0 && output === 0) return null;
  return { context: input + cached + output, input, cached, output };
}

export class PiHarness implements Harness {
  readonly id = "pi";

  async probe(env: HostEnv, signal: AbortSignal): Promise<HarnessInfo> {
    const base = { id: "pi" as const, label: HARNESS_LABELS.pi, models: [] };
    const binary = resolveBinary("pi", env);
    if (!binary) return { ...base, status: "not-installed" };
    const child = spawn(binary, ["--mode", "rpc", "--no-session", "--offline"], {
      env: env.env, signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      stdio: ["pipe", "pipe", "ignore"],
    });
    const lines = createInterface({ input: child.stdout });
    const reader = lines[Symbol.asyncIterator]();
    child.on("error", () => lines.close());
    child.stdin.on("error", () => lines.close());

    async function request<T>(command: string, params = {}): Promise<T | undefined> {
      child.stdin.write(JSON.stringify({ type: command, ...params }) + "\n");
      for (;;) {
        const next = await reader.next();
        if (next.done) throw new Error("Pi exited during model discovery");
        const reply = JSON.parse(next.value);
        if (reply.command === command) return reply.success ? reply.data : undefined;
      }
    }

    try {
      const available = (await request<{ models: PiModel[] }>("get_available_models"))?.models;
      if (!available) throw new Error("Pi could not list models");
      if (!available.length) return { ...base, status: "signed-out", detail: "Run pi and use /login" };
      const current = (await request<{ model?: PiModel; thinkingLevel?: string }>("get_state"));
      const defaultModel = current?.model && current.model.provider + "/" + current.model.id;
      const models: HarnessInfo["models"] = [];
      for (const model of available) {
        const id = model.provider + "/" + model.id;
        const selected = model.reasoning && await request("set_model", { provider: model.provider, modelId: model.id });
        const efforts = selected ? (await request<{ levels: string[] }>("get_available_thinking_levels"))?.levels : undefined;
        const defaultEffort = id === defaultModel && current?.thinkingLevel;
        models.push({ id, vision: model.input?.includes("image"), label: model.name + " · " + model.provider, efforts,
          defaultEffort: defaultEffort && efforts?.includes(defaultEffort) ? defaultEffort : undefined });
      }
      return { ...base, status: "ready", models, defaultModel: defaultModel ?? models[0]!.id };
    } finally {
      lines.close();
      await killTree(child);
    }
  }

  async open(options: OpenOptions): Promise<HarnessSession> {
    const binary = resolveBinary("pi", options.env);
    if (!binary) throw new Error("Pi CLI not found");
    const sessionId = options.resume && "pi" in options.resume ? options.resume.pi.sessionId : randomUUID();
    const cli = options.mcp?.cli ?? which("dapi", options.env);
    const instructions = (options.instructions ?? "") + (options.mcp
      ? '\nUse bash with "$ORBITAL_CLI" context to verify the project first, then "$ORBITAL_CLI" --help for editor commands. These commands access the live editor in place of direct MCP tools.'
      : "");
    let stop: (() => Promise<void>) | undefined;
    const interrupt = async () => { await stop?.(); };
    return {
      resume: { pi: { sessionId } },
      interrupt, close: interrupt, respond() {},
      async send(text, model, emit) {
        const rpc = !!model.images?.length;
        const child = spawn(binary, ["--mode", ...(rpc ? ["rpc"] : ["json", "-p"]), ...(options.textOnly ? ["--no-session", "--no-tools", "--no-extensions"] : ["--session-id", sessionId]),
          "--model", model.model, ...(model.effort ? ["--thinking", model.effort] : []), "--append-system-prompt", instructions], {
          detached: !!options.textOnly && process.platform !== "win32",
          cwd: options.cwd, env: { ...options.env.env, ORBITAL_CLI: cli ?? "dapi", ...(options.mcp ? { ORBITAL_PROJECT: options.cwd } : {}) },
        });
        if (options.textOnly) guardReviewChild(child, options.signal);
        let cancelled = false;
        let error = "";
        let stderr = "";
        let finished = false;
        const tools = new Map<string, Extract<Item, { kind: "tool" }>>();
        const result = new Promise<TurnOutcome>(resolve => {
          child.on("error", e => { error = e.message; });
          child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-2048); });
          child.stdin.on("error", e => { error = e.message; });
          child.on("close", code => {
            stop = undefined;
            if (cancelled) resolve({ status: "interrupted" });
            else if (error || (!rpc && code !== 0) || !finished) resolve({ status: "failed", error: error || stderr || "Pi exited before completing the turn" });
            else resolve({ status: "completed" });
          });
        });
        stop = async () => { cancelled = true; await killTree(child); await result; };
        createInterface({ input: child.stdout }).on("line", line => {
          let event;
          try { event = JSON.parse(line); } catch { return; }
          if (event.type === "message_end" && event.message.role === "assistant") {
            const message = event.message;
            if (message.stopReason === "error") error = message.errorMessage || "Pi failed";
            const usage = piUsage(event);
            if (usage) {
              const raw = message.usage;
              emit({ type: "usage", usage, reported: {
                inputTokens: raw.input === undefined && raw.cacheRead === undefined && raw.cacheWrite === undefined ? undefined : usage.input + usage.cached,
                cachedInputTokens: raw.cacheRead, outputTokens: raw.output,
              } });
            }
            for (const part of message.content) {
              if (part.type === "text") emit({ type: "item.completed", item: { kind: "assistant", id: newItemId("pi"), text: part.text } });
            }
          } else if (event.type === "tool_execution_start") {
            const item = { kind: "tool", id: newItemId("pi"), name: event.toolName, title: event.toolName,
              detail: summarizeInput(event.args), status: "running" } as const;
            tools.set(event.toolCallId, item);
            emit({ type: "item.started", item });
          } else if (event.type === "tool_execution_end") {
            const item = tools.get(event.toolCallId);
            if (item) emit({ type: "item.completed", item: { ...item, ...collectResult(event.result?.content ?? []), status: event.isError ? "failed" : "done" } });
          } else if (event.type === "agent_end") {
            finished = true;
            if (rpc) void killTree(child);
          } else if (rpc && event.type === "response" && !event.success) {
            error = event.error || "Pi rejected the prompt";
            void killTree(child);
          }
        });
        if (rpc) child.stdin.write(JSON.stringify({ type: "prompt", message: text, images: imageBlocks(model.images) }) + "\n");
        else child.stdin.end(text);
        return result;
      },
    };
  }
}
