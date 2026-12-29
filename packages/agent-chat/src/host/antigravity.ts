/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Antigravity and OpenCode 2 through ACP: the Agent Client Protocol, JSON-RPC over the
// child's stdio. Only the handful of methods we use are typed; the rest is
// ignored. Model ids carry their effort ("gemini-4-neon-high"), so the picker
// shows no separate effort.

import { execFile, spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";

import { HARNESS_LABELS } from "../protocol";
import { killTree, needsShell, quoteArg, resolveBinary, runOnce, parseVersion, which } from "./env";
import { JsonRpcPeer, RpcError } from "./jsonrpc";
import { imageBlocks, QuestionBox, newItemId, summarizeInput, truncateDetail } from "./harness";

import type { ChildProcess } from "node:child_process";
import type { HarnessInfo, Item, Question, RequestResponse, Usage } from "../protocol";
import type { HostEnv } from "./env";
import type { Emit, Harness, HarnessSession, OpenOptions, ResumeCursor, TurnModel, TurnOutcome } from "./harness";

const PROBE_TIMEOUT_MS = 20_000;
const exec = promisify(execFile);

const STATIC_MODELS = [
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (high)" },
  { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (medium)" },
];

type Model = { modelId?: string; name?: string };
type AcpId = "antigravity" | "opencode2";
type ConfigOption = { id: string; currentValue?: string; options?: { value: string; name: string }[] };
type SessionResult = { configOptions?: ConfigOption[]; sessionId?: string; models?: { availableModels?: Model[]; currentModelId?: string } };
type Update = {
  sessionUpdate?: string;
  content?: { type?: string; text?: string };
  toolCallId?: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  usage?: { used?: number; size?: number; input?: number; cached?: number; output?: number };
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

async function initialize(peer: JsonRpcPeer): Promise<{ version?: string; vision: boolean }> {
  const result = (await peer.request("initialize", { protocolVersion: 1, clientCapabilities: {} })) as { agentCapabilities?: { promptCapabilities?: { image?: boolean } }; agentInfo?: { version?: string } };
  return { version: result.agentInfo?.version, vision: result.agentCapabilities?.promptCapabilities?.image === true };
}

/** The picker's models from `session/new`; the static fallback when the agent lists none. */
export function antigravityModels(result: SessionResult): Pick<HarnessInfo, "models" | "defaultModel"> {
  const models = (result.models?.availableModels ?? [])
    .filter((model) => model.modelId)
    .map((model) => ({ id: model.modelId!, label: model.name ?? model.modelId! }));
  if (!models.length) return { models: STATIC_MODELS, defaultModel: STATIC_MODELS[0]!.id };
  return { models, defaultModel: result.models?.currentModelId ?? models[0]!.id };
}

function modelConfig(result: SessionResult) {
  return result.configOptions?.find(option => option.id === "model");
}

function effortConfig(result: SessionResult | null | undefined) {
  return result?.configOptions?.find(option => option.id === "effort");
}

function openCodeModels(result: SessionResult): Pick<HarnessInfo, "models" | "defaultModel"> {
  const config = modelConfig(result);
  const models = (config?.options ?? [])
    .filter(option => option.value)
    .map(option => ({ id: option.value, label: option.name || option.value }));
  if (!models.length) throw new Error("No OpenCode 2 models available. Run `opencode auth login`");

  // Do not switch the probe session through every model. OpenCode projects can
  // expose hundreds of models, and each switch is an RPC round trip that can
  // exceed the probe timeout (and can trigger provider/network work). The
  // selected model's effort options are refreshed in `selectModel` when a chat
  // actually opens; the picker only needs the model inventory here.
  const defaultModel = config?.currentValue ?? models[0]!.id;
  const efforts = effortConfig(result)?.options
    ?.map(option => option.value)
    .filter(value => value && value !== "default");
  return {
    models: models.map(model => model.id === defaultModel && efforts?.length ? { ...model, efforts } : model),
    defaultModel,
  };
}

const textOf = (content: Update["content"]): string => (content?.type === "text" ? (content.text ?? "") : "");

/** Converts ACP's optional usage_update payload to the chat protocol's usage shape. */
export function acpUsage(update: Update): Usage | null {
  if (update.sessionUpdate !== "usage_update" || !update.usage) return null;
  const used = update.usage.used;
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0) return null;
  return {
    context: used,
    input: typeof update.usage.input === "number" ? Math.max(0, update.usage.input) : 0,
    cached: typeof update.usage.cached === "number" ? Math.max(0, update.usage.cached) : 0,
    output: typeof update.usage.output === "number" ? Math.max(0, update.usage.output) : 0,
  };
}

function safeStringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

type Turn = { emit: Emit; resolve(outcome: TurnOutcome): void; text: { id: string; kind: "assistant" | "reasoning" } | null; tools: Map<string, Item & { kind: "tool" }> };

class AcpSession implements HarnessSession {
  resume: ResumeCursor;
  private turn: Turn | null = null;
  private questions: QuestionBox | null = null;
  private interrupting = false;
  private closed = false;
  private vision = false;
  private textOnly = false;
  private model: string | null;
  private effort?: ConfigOption;
  private pendingInstructions: string | undefined;

  private readonly child: ChildProcess;
  private readonly peer: JsonRpcPeer;
  private readonly sessionId: string;

  private readonly agent: AcpId;

  constructor(agent: AcpId, child: ChildProcess, peer: JsonRpcPeer, sessionId: string, model: string | null, pendingInstructions: string | undefined) {
    this.child = child;
    this.peer = peer;
    this.sessionId = sessionId;
    this.model = model;
    this.pendingInstructions = pendingInstructions;
    this.agent = agent;
    this.resume = agent === "opencode2" ? { opencode2: { sessionId } } : { antigravity: { sessionId } };
    peer.onNotification = (method, params) => this.onNotification(method, params);
    peer.onRequest = (method, params) => this.onRequest(method, params);
    peer.onClose = () => {
      this.closed = true;
      this.finish(this.interrupting ? { status: "interrupted" } : { status: "failed", error: HARNESS_LABELS[this.agent] + " exited" });
    };
  }

  static async start(agent: AcpId, options: OpenOptions, command: AntigravityCommand): Promise<AcpSession> {
    options.signal?.throwIfAborted();
    const child = spawnAcp(command, options.cwd, options.env.env);
    const peer = new JsonRpcPeer(child);
    let closing: Promise<void> | undefined;
    const abort = () => { closing ??= killTree(child); };
    options.signal?.addEventListener("abort", abort, { once: true });
    try {
      const { vision } = await initialize(peer);
      const mcpServers = options.mcp ? [{ type: "http", name: "diffusion", url: options.mcp.url, headers: [] }] : [];
      const cursor = options.resume;
      const resumeId = agent === "opencode2"
        ? cursor && "opencode2" in cursor && cursor.opencode2.sessionId
        : cursor && "antigravity" in cursor && cursor.antigravity.sessionId;
      let sessionId: string | null = null;
      let state: SessionResult | null = null;
      if (resumeId) {
        try {
          state = (await peer.request("session/load", { sessionId: resumeId, cwd: options.cwd, mcpServers })) as SessionResult | null;
          sessionId = resumeId;
        } catch (error) {
          if (options.privateAcp) throw new Error(`Could not resume the ${HARNESS_LABELS[agent]} session`);
          if (!(error instanceof RpcError)) throw error;
          options.emit({ type: "item.completed", item: { id: newItemId("n"), kind: "notice", level: "info", text: `Previous ${HARNESS_LABELS[agent]} session not found — started fresh` } });
        }
      }
      if (!sessionId) {
        state = (await peer.request("session/new", { cwd: options.cwd, mcpServers })) as SessionResult;
        if (!state.sessionId) throw new Error(HARNESS_LABELS[agent] + " did not return a session id");
        sessionId = state.sessionId;
      }
      const current = state && (modelConfig(state)?.currentValue ?? state.models?.currentModelId);
      const session = new AcpSession(agent, child, peer, sessionId, current ?? null, resumeId === sessionId ? undefined : options.instructions);
      session.vision = vision;
      session.textOnly = !!options.textOnly;
      session.effort = effortConfig(state);
      await session.selectModel(options.model);
      options.signal?.throwIfAborted();
      return session;
    } catch (error) {
      abort();
      await closing;
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", abort);
    }
  }

  private async selectModel(model: string): Promise<void> {
    if (!model || model === this.model) return;
    if (this.agent === "opencode2") {
      const state = await this.peer.request("session/set_config_option", { sessionId: this.sessionId, configId: "model", value: model }) as SessionResult;
      this.effort = effortConfig(state);
    } else {
      await this.peer.request("session/set_model", { sessionId: this.sessionId, modelId: model });
    }
    this.model = model;
  }

  async send(text: string, selection: TurnModel, emit: Emit, signal?: AbortSignal, beforePrompt?: () => Promise<void>): Promise<TurnOutcome> {
    if (selection.images?.length && !this.vision) return { status: "failed", reason: "no-vision" };
    if (this.turn) throw new Error("A turn is already running");
    if (this.closed) throw new Error(HARNESS_LABELS[this.agent] + " exited");
    this.interrupting = false;
    await this.selectModel(selection.model);
    const effort = selection.effort ?? "default";
    if (this.agent === "opencode2" && this.effort?.currentValue !== effort &&
        this.effort?.options?.some(option => option.value === effort)) {
      const state = await this.peer.request("session/set_config_option", {
        sessionId: this.sessionId, configId: "effort", value: effort,
      }) as SessionResult;
      this.effort = effortConfig(state);
    }
    if (signal?.aborted) return { status: "interrupted" };
    if (beforePrompt) await beforePrompt();
    if (signal?.aborted) return { status: "interrupted" };
    this.questions = new QuestionBox(emit);
    // shortcut: instructions ride on the first prompt; switch to session _meta if agy honors it reliably.
    const prompt = this.pendingInstructions ? `${this.pendingInstructions}\n\n${text}` : text;
    this.pendingInstructions = undefined;
    return new Promise<TurnOutcome>((resolve, reject) => {
      this.turn = { emit, resolve, text: null, tools: new Map() };
      this.peer
        .request("session/prompt", { sessionId: this.sessionId, prompt: [{ type: "text", text: prompt }, ...imageBlocks(selection.images)] })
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
    const usage = acpUsage(update);
    if (usage) {
      turn.emit({ type: "usage", usage });
      return;
    }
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
    if (this.textOnly || !box || !options.length) return cancelled;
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

export class AcpHarness implements Harness {
  readonly id: AcpId;

  private readonly override?: AntigravityCommand;

  constructor(id: AcpId, override?: AntigravityCommand) {
    this.id = id;
    this.override = override;
  }

  private async command(env: HostEnv, privateAcp?: boolean): Promise<AntigravityCommand | null> {
    if (this.override) return this.override;
    const resolve = privateAcp ? which : resolveBinary;
    if (this.id === "opencode2") {
      const binary = resolve("opencode2", env) ?? resolve("opencode", env);
      if (!binary || (privateAcp && !isAbsolute(binary))) return null;
      const version = privateAcp
        ? await exec(binary, ["--version"], { cwd: "/", env: env.env, timeout: 10_000 }).then(({ stdout }) => stdout, () => null)
        : await runOnce(binary, ["--version"], env);
      if (!parseVersion(version)?.startsWith("2.")) return null;
      return { binary, args: ["acp"] };
    }
    const binary = resolve("agy", env) ?? resolve("antigravity", env);
    return binary && (!privateAcp || isAbsolute(binary)) ? { binary, args: ["acp"] } : null;
  }

  async probe(env: HostEnv, signal: AbortSignal, privateAcp?: boolean): Promise<HarnessInfo> {
    const label = HARNESS_LABELS[this.id];
    const command = await this.command(env, privateAcp);
    if (!command) return { id: this.id, label, status: "not-installed", detail: `Install ${label}, then reopen the picker`, models: [] };

    signal.throwIfAborted();
    const cwd = privateAcp ? "/" : process.cwd();
    const child = spawnAcp(command, cwd, env.env);
    const peer = new JsonRpcPeer(child);
    const timer = setTimeout(() => void killTree(child), PROBE_TIMEOUT_MS);
    const onAbort = () => void killTree(child);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const { version, vision } = await initialize(peer);
      const created = (await peer.request("session/new", { cwd, mcpServers: [] })) as SessionResult;
      const listed = this.id === "opencode2" ? openCodeModels(created) : antigravityModels(created);
      return { id: this.id, label, status: "ready", version, ...listed, models: listed.models.map(model => ({ ...model, vision })) };
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      if (this.id === "opencode2") {
        return { id: this.id, label, status: /log ?in|auth|sign ?in/i.test(message) ? "signed-out" : "error", detail: message, models: [] };
      }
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
    const command = await this.command(options.env, options.privateAcp);
    if (!command) throw new Error(HARNESS_LABELS[this.id] + " is not installed");
    return AcpSession.start(this.id, options, command);
  }
}

export class AntigravityHarness extends AcpHarness {
  constructor(override?: AntigravityCommand) {
    super("antigravity", override);
  }
}
