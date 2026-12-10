/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Antigravity through `agy acp`: the Agent Client Protocol, JSON-RPC over the
// child's stdio. Only the handful of methods we use are typed; the rest is
// ignored. Model ids carry their effort ("gemini-4-neon-high"), so the picker
// shows no separate effort.

import { spawn } from "node:child_process";

import { HARNESS_LABELS } from "../protocol";
import { killTree, needsShell, quoteArg, resolveBinary } from "./env";
import { JsonRpcPeer, RpcError } from "./jsonrpc";
import { QuestionBox, newItemId, summarizeInput, truncateDetail } from "./harness";

import type { ChildProcess } from "node:child_process";
import type { HarnessInfo, Item, Question, RequestResponse } from "../protocol";
import type { HostEnv } from "./env";
import type { Emit, Harness, HarnessSession, OpenOptions, ResumeCursor, TurnModel, TurnOutcome } from "./harness";

const PROBE_TIMEOUT_MS = 20_000;

const STATIC_MODELS = [
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (high)" },
  { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (medium)" },
];

type Model = { modelId?: string; name?: string };
type SessionResult = { sessionId?: string; models?: { availableModels?: Model[]; currentModelId?: string } };
type Update = {
  sessionUpdate?: string;
  content?: { type?: string; text?: string };
  toolCallId?: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
};
type PermissionRequest = {
  toolCall?: { title?: string; rawInput?: unknown };
  options?: { optionId?: string; name?: string; kind?: string }[];
};

/** Where to start the child; tests point it at a fake. */
export type AntigravityCommand = { binary: string; args: string[] };

function spawnAcp(command: AntigravityCommand, cwd: string, env: Record<string, string>): ChildProcess {
  const shell = needsShell(command.binary);
  return spawn(shell ? `"${command.binary}"` : command.binary, shell ? command.args.map(quoteArg) : command.args, {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    shell,
    windowsHide: true,
  });
}

async function initialize(peer: JsonRpcPeer): Promise<{ version?: string }> {
  const result = (await peer.request("initialize", { protocolVersion: 1, clientCapabilities: {} })) as { agentInfo?: { version?: string } };
  return { version: result.agentInfo?.version };
}

/** The picker's models from `session/new`; the static fallback when the agent lists none. */
export function antigravityModels(result: SessionResult): Pick<HarnessInfo, "models" | "defaultModel"> {
  const models = (result.models?.availableModels ?? [])
    .filter((model) => model.modelId)
    .map((model) => ({ id: model.modelId!, label: model.name ?? model.modelId! }));
  if (!models.length) return { models: STATIC_MODELS, defaultModel: STATIC_MODELS[0]!.id };
  return { models, defaultModel: result.models?.currentModelId ?? models[0]!.id };
}

const textOf = (content: Update["content"]): string => (content?.type === "text" ? (content.text ?? "") : "");

function safeStringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

type Turn = { emit: Emit; resolve(outcome: TurnOutcome): void; text: { id: string; kind: "assistant" | "reasoning" } | null; tools: Map<string, Item & { kind: "tool" }> };

class AntigravitySession implements HarnessSession {
  resume: ResumeCursor;
  private turn: Turn | null = null;
  private questions: QuestionBox | null = null;
  private interrupting = false;
  private closed = false;
  private model: string | null;
  private pendingInstructions: string | undefined;

  private readonly child: ChildProcess;
  private readonly peer: JsonRpcPeer;
  private readonly sessionId: string;

  constructor(child: ChildProcess, peer: JsonRpcPeer, sessionId: string, model: string | null, pendingInstructions: string | undefined) {
    this.child = child;
    this.peer = peer;
    this.sessionId = sessionId;
    this.model = model;
    this.pendingInstructions = pendingInstructions;
    this.resume = { antigravity: { sessionId } };
    peer.onNotification = (method, params) => this.onNotification(method, params);
    peer.onRequest = (method, params) => this.onRequest(method, params);
    peer.onClose = () => {
      this.closed = true;
      this.finish(this.interrupting ? { status: "interrupted" } : { status: "failed", error: "Antigravity exited" });
    };
  }

  static async start(options: OpenOptions, command: AntigravityCommand): Promise<AntigravitySession> {
    const child = spawnAcp(command, options.cwd, options.env.env);
    const peer = new JsonRpcPeer(child);
    try {
      await initialize(peer);
      const mcpServers = options.mcp ? [{ type: "http", name: "diffusion", url: options.mcp.url, headers: [] }] : [];
      const resumeId = options.resume && "antigravity" in options.resume ? options.resume.antigravity.sessionId : null;
      let sessionId: string | null = null;
      let current: string | undefined;
      if (resumeId) {
        try {
          const loaded = (await peer.request("session/load", { sessionId: resumeId, cwd: options.cwd, mcpServers })) as SessionResult | null;
          sessionId = resumeId;
          current = loaded?.models?.currentModelId;
        } catch (error) {
          if (!(error instanceof RpcError)) throw error;
          options.emit({ type: "item.completed", item: { id: newItemId("n"), kind: "notice", level: "info", text: "Previous Antigravity session not found — started fresh" } });
        }
      }
      if (!sessionId) {
        const created = (await peer.request("session/new", { cwd: options.cwd, mcpServers })) as SessionResult;
        if (!created.sessionId) throw new Error("Antigravity did not return a session id");
        sessionId = created.sessionId;
        current = created.models?.currentModelId;
      }
      const session = new AntigravitySession(child, peer, sessionId, current ?? null, resumeId === sessionId ? undefined : options.instructions);
      await session.selectModel(options.model);
      return session;
    } catch (error) {
      await killTree(child);
      throw error;
    }
  }

  private async selectModel(model: string): Promise<void> {
    if (!model || model === this.model) return;
    await this.peer.request("session/set_model", { sessionId: this.sessionId, modelId: model });
    this.model = model;
  }

  async send(text: string, selection: TurnModel, emit: Emit): Promise<TurnOutcome> {
    if (this.turn) throw new Error("A turn is already running");
    if (this.closed) throw new Error("Antigravity exited");
    this.interrupting = false;
    await this.selectModel(selection.model);
    this.questions = new QuestionBox(emit);
    // shortcut: instructions ride on the first prompt; switch to session _meta if agy honors it reliably.
    const prompt = this.pendingInstructions ? `${this.pendingInstructions}\n\n${text}` : text;
    this.pendingInstructions = undefined;
    return new Promise<TurnOutcome>((resolve, reject) => {
      this.turn = { emit, resolve, text: null, tools: new Map() };
      this.peer
        .request("session/prompt", { sessionId: this.sessionId, prompt: [{ type: "text", text: prompt }] })
        .then((result) => {
          const reason = ((result ?? {}) as { stopReason?: string }).stopReason;
          this.finish(reason === "cancelled" || this.interrupting ? { status: "interrupted" } : { status: "completed" });
        })
        .catch((error: Error) => {
          this.turn = null;
          this.questions?.cancelAll();
          this.questions = null;
          if (this.interrupting) resolve({ status: "interrupted" });
          else reject(error);
        });
    });
  }

  private finish(outcome: TurnOutcome): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = null;
    this.questions?.cancelAll();
    this.questions = null;
    turn.resolve(outcome);
  }

  respond(requestId: string, response: RequestResponse): void {
    this.questions?.settle(requestId, response);
  }

  async interrupt(): Promise<void> {
    const turn = this.turn;
    if (!turn) return;
    this.interrupting = true;
    this.questions?.cancelAll();
    this.peer.notify("session/cancel", { sessionId: this.sessionId });
    const done = new Promise<void>((resolve) => {
      const previous = turn.resolve;
      turn.resolve = (outcome) => {
        previous(outcome);
        resolve();
      };
    });
    await Promise.race([done, new Promise<void>((resolve) => setTimeout(resolve, 5000))]);
    this.finish({ status: "interrupted" });
  }

  async close(): Promise<void> {
    if (this.turn) await this.interrupt();
    this.closed = true;
    try {
      this.child.stdin?.end();
    } catch {
      // Already closed.
    }
    await killTree(this.child);
  }

  private onNotification(method: string, params: unknown): void {
    const turn = this.turn;
    if (method !== "session/update" || !turn) return;
    const update = ((params ?? {}) as { update?: Update }).update ?? {};
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const delta = textOf(update.content);
        if (!delta) return;
        const kind = update.sessionUpdate === "agent_message_chunk" ? "assistant" : "reasoning";
        if (turn.text?.kind !== kind) {
          turn.text = { id: newItemId("x"), kind };
          turn.emit({ type: "item.started", item: { id: turn.text.id, kind, text: "" } });
        }
        turn.emit({ type: "item.delta", itemId: turn.text.id, text: delta });
        return;
      }
      case "tool_call": {
        const id = update.toolCallId ?? newItemId("t");
        turn.text = null;
        const item: Item & { kind: "tool" } = {
          id,
          kind: "tool",
          name: update.kind ?? "tool",
          title: update.title ?? update.kind ?? "tool",
          detail: update.rawInput !== undefined ? summarizeInput(update.rawInput) : undefined,
          status: "running",
        };
        turn.tools.set(id, item);
        turn.emit({ type: "item.started", item });
        return;
      }
      case "tool_call_update": {
        const id = update.toolCallId;
        const previous = id ? turn.tools.get(id) : undefined;
        if (!id || !previous || (update.status !== "completed" && update.status !== "failed")) return;
        turn.tools.delete(id);
        const out = update.rawOutput !== undefined ? safeStringify(update.rawOutput) : undefined;
        turn.emit({
          type: "item.completed",
          item: { ...previous, status: update.status === "failed" ? "failed" : "done", ...(out ? { output: truncateDetail(out) } : {}) },
        });
        return;
      }
      default:
        return;
    }
  }

  private async onRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== "session/request_permission") throw new RpcError({ code: -32601, message: `Unsupported request ${method}` });
    const request = (params ?? {}) as PermissionRequest;
    const options = (request.options ?? []).filter((option) => option.optionId);
    const cancelled = { outcome: { outcome: "cancelled" } };
    const box = this.questions;
    if (!box || !options.length) return cancelled;
    const question: Question = {
      id: "permission",
      header: "Permission",
      question: request.toolCall?.title ?? "Allow this action?",
      options: options.map((option) => ({ label: option.name ?? option.optionId!, description: "" })),
      multiSelect: false,
      allowOther: false,
      secret: false,
    };
    const response = await box.ask([question]);
    if (response === "skip" || response === "cancel") return cancelled;
    const label = response.answers[question.id]?.[0];
    const picked = options.find((option) => (option.name ?? option.optionId) === label);
    return picked ? { outcome: { outcome: "selected", optionId: picked.optionId } } : cancelled;
  }
}

export class AntigravityHarness implements Harness {
  readonly id = "antigravity" as const;

  private readonly override?: AntigravityCommand;

  constructor(override?: AntigravityCommand) {
    this.override = override;
  }

  private command(env: HostEnv): AntigravityCommand | null {
    if (this.override) return this.override;
    const binary = resolveBinary("agy", env) ?? resolveBinary("antigravity", env);
    return binary ? { binary, args: ["acp"] } : null;
  }

  async probe(env: HostEnv, signal: AbortSignal): Promise<HarnessInfo> {
    const label = HARNESS_LABELS.antigravity;
    const command = this.command(env);
    if (!command) return { id: this.id, label, status: "not-installed", detail: "Install Antigravity, then reopen the picker", models: [] };

    const child = spawnAcp(command, process.cwd(), env.env);
    const peer = new JsonRpcPeer(child);
    const timer = setTimeout(() => void killTree(child), PROBE_TIMEOUT_MS);
    const onAbort = () => void killTree(child);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const { version } = await initialize(peer);
      const created = (await peer.request("session/new", { cwd: process.cwd(), mcpServers: [] })) as SessionResult;
      return { id: this.id, label, status: "ready", version, ...antigravityModels(created) };
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      if (/log ?in|auth|unauthori[sz]ed|sign ?in/i.test(message)) {
        return { id: this.id, label, status: "signed-out", detail: "Run `agy` in a terminal to sign in", models: [] };
      }
      return { id: this.id, label, status: "ready", detail: /exited/i.test(message) ? undefined : message, models: STATIC_MODELS, defaultModel: STATIC_MODELS[0]!.id };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      void killTree(child);
    }
  }

  async open(options: OpenOptions): Promise<HarnessSession> {
    const command = this.command(options.env);
    if (!command) throw new Error("Antigravity is not installed");
    return AntigravitySession.start(options, command);
  }
}
