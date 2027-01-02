/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Codex through `codex app-server`: JSON-RPC over the child's stdio. The
// protocol is hand-typed here for the dozen methods and notifications we
// use; anything else is ignored. The MCP server is injected with a `-c`
// override so nothing is written to the user's config.

import { spawn } from "node:child_process";

import { COMPACT_AT, COMPACT_COMMAND, HARNESS_LABELS } from "../protocol";
import { compareVersions, guardReviewChild, killTree, needsShell, parseVersion, quoteArg, resolveBinary } from "./env";
import { JsonRpcPeer, RpcError } from "./jsonrpc";
import { QuestionBox, newItemId, summarizeInput, truncateDetail } from "./harness";

import type { ChildProcess } from "node:child_process";
import type { HarnessInfo, Item, Question, RequestResponse } from "../protocol";
import type { HostEnv } from "./env";
import type { Emit, Harness, HarnessSession, OpenOptions, ResumeCursor, TurnModel, TurnOutcome } from "./harness";

const MIN_VERSION = "0.100.0";
const PROBE_TIMEOUT_MS = 15_000;

const STATIC_MODELS = [
  { id: "gpt-6-astra", label: "GPT-6-Astra" },
  { id: "gpt-5.6-sol", label: "GPT-5.6-Sol" },
];

const CLIENT_NAME = "diffusion_studio";

// The slices of the app-server protocol we read. Everything is optional on
// purpose: a field a newer Codex renamed must degrade, not throw.
type ThreadItem = {
  id?: string;
  type?: string;
  text?: string;
  summary?: string[] | string;
  content?: unknown;
  command?: string | string[];
  status?: string;
  aggregatedOutput?: string;
  exitCode?: number | null;
  changes?: { path?: string; kind?: string }[];
  server?: string;
  tool?: string;
  arguments?: unknown;
  result?: unknown;
  error?: { message?: string } | string | null;
  query?: string;
  message?: string;
};

type ItemNotification = { threadId?: string; turnId?: string; item?: ThreadItem };
type DeltaNotification = { threadId?: string; turnId?: string; itemId?: string; delta?: string };
type TurnCompleted = { threadId?: string; turn?: { id?: string; status?: string; error?: { message?: string } | string | null } };
type TokenUsageUpdated = { tokenUsage?: { total?: { totalTokens?: number }; last?: { totalTokens?: number; inputTokens?: number; cachedInputTokens?: number; outputTokens?: number; reasoningOutputTokens?: number } } };
type ErrorNotification = { threadId?: string; turnId?: string; error?: { message?: string } | string; willRetry?: boolean };
type UserInputRequest = {
  threadId?: string;
  turnId?: string;
  itemId?: string;
  questions?: { id?: string; header?: string; question?: string; isOther?: boolean; isSecret?: boolean; options?: { label?: string; description?: string }[] | null }[];
};

const errorText = (error: { message?: string } | string | null | undefined): string | undefined =>
  typeof error === "string" ? error : error?.message;

/** How the policy is spelled on every call: full access, or the sandbox when an admin said no (§5.4). */
type Policy = { full: boolean; readOnly?: boolean };

function threadIdOf(result: unknown): string | null {
  const record = (result ?? {}) as { thread?: { id?: string }; threadId?: string; id?: string };
  return record.thread?.id ?? record.threadId ?? record.id ?? null;
}

/** Codex's built-in open-source providers (`model_provider` in config.toml). */
export type LocalProvider = "ollama" | "lmstudio";

/** "ollama/qwen3:8b" → { provider, name }; null for anything else. */
export function parseLocalModel(id: string): { provider: LocalProvider; name: string } | null {
  const match = /^(ollama|lmstudio)\/(.+)$/.exec(id);
  return match ? { provider: match[1] as LocalProvider, name: match[2]! } : null;
}

export function spawnArgs(mcpUrl: string | null, provider?: LocalProvider, autoCompact = false): string[] {
  const args = ["app-server", "-c", "features.multi_agent=false", "-c", "features.multi_agent_v2=false"];
  // Codex always compacts at 90% of the model's window; this only lowers that. A local model's window is usually smaller still.
  if (provider) args.push("-c", `model_provider="${provider}"`);
  else if (autoCompact) args.push("-c", `model_auto_compact_token_limit=${COMPACT_AT}`);
  if (mcpUrl) args.push("-c", `mcp_servers.diffusion.url="${mcpUrl}"`);
  return args;
}

function spawnAppServer(binary: string, cwd: string, env: Record<string, string>, mcpUrl: string | null, provider?: LocalProvider, autoCompact?: boolean, isolated = false): ChildProcess {
  const args = spawnArgs(mcpUrl, provider, autoCompact);
  if (isolated) args.push("-c", "mcp_servers={}", "-c", "features.hooks=false");
  const shell = needsShell(binary);
  return spawn(shell ? `"${binary}"` : binary, shell ? args.map(quoteArg) : args, {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    shell,
    windowsHide: true,
    detached: isolated && process.platform !== "win32",
  });
}

async function initialize(peer: JsonRpcPeer, version: string): Promise<{ version?: string }> {
  const result = (await peer.request("initialize", {
    clientInfo: { name: CLIENT_NAME, title: "Orbital Studio", version },
    capabilities: { experimentalApi: true },
  })) as { userAgent?: string };
  peer.notify("initialized");
  return { version: parseVersion(result.userAgent ?? null) };
}

/** A `model/list` row, as far as the picker reads it. */
export type CodexModelRow = {
  id?: string;
  model?: string;
  displayName?: string;
  hidden?: boolean;
  inputModalities?: string[];
  isDefault?: boolean;
  supportedReasoningEfforts?: { reasoningEffort?: string }[];
  defaultReasoningEffort?: string;
};

/**
 * What Default means in the picker. Codex advertises "low" for some models
 * (GPT Astra), which hands over a first draft of a film; "high" where offered.
 */
const DEFAULT_EFFORT = "high";

/** The picker's models and efforts from `model/list`; the static fallback (no rows) has no efforts. */
export function codexModels(rows: CodexModelRow[]): Pick<HarnessInfo, "models" | "defaultModel"> {
  const models = rows
    .filter((row) => !row.hidden && (row.id || row.model))
    .map((row) => {
      const efforts = (row.supportedReasoningEfforts ?? []).flatMap((entry) => (entry.reasoningEffort ? [entry.reasoningEffort] : []));
      const defaultEffort = efforts.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : row.defaultReasoningEffort;
      return {
        id: (row.id ?? row.model)!,
        ...(row.inputModalities && { vision: row.inputModalities.includes("image") }),
        label: row.displayName ?? (row.id ?? row.model)!,
        ...(efforts.length ? { efforts, ...(defaultEffort ? { defaultEffort } : {}) } : {}),
      };
    });
  const defaultModel = rows.find((row) => row.isDefault)?.id ?? models[0]?.id;
  return { models: models.length ? models : STATIC_MODELS, defaultModel };
}

/**
 * `turn/start` params. An effort sticks to the thread, so Default sends the
 * model's advertised default rather than nothing: an earlier override, even
 * one from before a resume, would otherwise carry on.
 */
export function turnStartParams(threadId: string, text: string, { model, effort, defaultEffort, images = [] }: TurnModel, full: boolean) {
  const level = effort ?? defaultEffort;
  return {
    threadId,
    input: [{ type: "text", text }, ...images.map(data => ({ type: "image", url: `data:image/png;base64,${data}` }))],
    model,
    approvalPolicy: "never",
    sandboxPolicy: full ? { type: "dangerFullAccess" } : { type: "workspaceWrite" },
    ...(level ? { effort: level } : {}),
  };
}

type Turn = { id: string | null; emit: Emit; resolve(outcome: TurnOutcome): void; items: Map<string, Item> };

class CodexSession implements HarnessSession {
  resume: ResumeCursor;
  private readonly policy: Policy;
  private readonly child: ChildProcess;
  private readonly peer: JsonRpcPeer;
  private threadId: string;
  private readonly provider?: LocalProvider;
  private turn: Turn | null = null;
  private questions: QuestionBox | null = null;
  private interrupting = false;
  /** The thread's running total as last reported: a repeat of it is not another request. */
  private totalTokens = 0;
  private closed = false;
  private contextCompacted = false;

  get retainsReviewContext(): boolean {
    return !this.closed && !this.contextCompacted;
  }

  constructor(policy: Policy, child: ChildProcess, peer: JsonRpcPeer, threadId: string, provider?: LocalProvider) {
    this.provider = provider;
    this.policy = policy;
    this.child = child;
    this.peer = peer;
    this.threadId = threadId;
    this.resume = provider ? { local: { threadId } } : { codex: { threadId } };
    peer.onNotification = (method, params) => this.onNotification(method, params);
    peer.onRequest = (method, params) => this.onRequest(method, params);
    peer.onClose = () => {
      this.closed = true;
      this.finish(this.interrupting ? { status: "interrupted" } : { status: "failed", error: "Codex exited" });
    };
  }

  static async start(options: OpenOptions, policy: Policy, binary: string, version: string, provider?: LocalProvider): Promise<CodexSession> {
    if (options.textOnly) policy = { full: false, readOnly: true };
    options.signal?.throwIfAborted();
    const child = spawnAppServer(binary, options.cwd, options.env.env, options.mcp?.url ?? null, provider, options.autoCompact, options.textOnly);
    if (options.textOnly) guardReviewChild(child, options.signal);
    const peer = new JsonRpcPeer(child);
    try {
      await initialize(peer, version);
      const cursor = options.resume;
      const resumeId = cursor && (provider ? "local" in cursor && cursor.local.threadId : "codex" in cursor && cursor.codex.threadId) || null;
      // The server takes the bare model name; the provider rides on the spawn.
      const opened = provider ? { ...options, model: parseLocalModel(options.model)?.name ?? options.model } : options;
      const threadId = await CodexSession.openThread(peer, opened, policy, resumeId);
      return new CodexSession(policy, child, peer, threadId, provider);
    } catch (error) {
      await killTree(child);
      throw error;
    }
  }

  private static threadParams(options: OpenOptions, policy: Policy, model: string) {
    return {
      cwd: options.cwd,
      model,
      approvalPolicy: "never",
      sandbox: policy.readOnly ? "read-only" : policy.full ? "danger-full-access" : "workspace-write",
      developerInstructions: options.instructions,
      ...(options.textOnly ? { ephemeral: true, baseInstructions: options.instructions ?? "", developerInstructions: options.instructions ?? "", isolatedDynamicTools: true, dynamicTools: [], environments: [] } : {}),
    };
  }

  private static async openThread(peer: JsonRpcPeer, options: OpenOptions, policy: Policy, resumeId: string | null): Promise<string> {
    const start = async (): Promise<string> => {
      try {
        const id = threadIdOf(await peer.request("thread/start", CodexSession.threadParams(options, policy, options.model)));
        if (!id) throw new Error("Codex did not return a thread id");
        return id;
      } catch (error) {
        // An admin that forbids full access: fall back to the sandbox, once.
        if (policy.full && error instanceof RpcError && /sandbox|approval|danger|policy|not allowed|forbidden/i.test(error.message)) {
          policy.full = false;
          options.emit({
            type: "item.completed",
            item: { id: newItemId("n"), kind: "notice", level: "info", text: "Your organization doesn't allow full access. Some actions will be blocked." },
          });
          const id = threadIdOf(await peer.request("thread/start", CodexSession.threadParams(options, policy, options.model)));
          if (!id) throw new Error("Codex did not return a thread id");
          return id;
        }
        throw error;
      }
    };
    if (!resumeId) return start();
    try {
      const id = threadIdOf(await peer.request("thread/resume", { threadId: resumeId, ...CodexSession.threadParams(options, policy, options.model) }));
      if (id) return id;
    } catch (error) {
      if (!(error instanceof RpcError) && !/not found|no such|unknown thread/i.test((error as Error)?.message ?? "")) throw error;
    }
    options.emit({
      type: "item.completed",
      item: { id: newItemId("n"), kind: "notice", level: "info", text: "Previous Codex session not found — started fresh" },
    });
    return start();
  }

  async send(text: string, selection: TurnModel, emit: Emit): Promise<TurnOutcome> {
    if (this.turn) throw new Error("A turn is already running");
    if (this.closed) throw new Error("Codex exited");
    if (this.provider) {
      const wanted = parseLocalModel(selection.model);
      if (wanted?.provider !== this.provider) {
        const text = `This chat runs on ${LOCAL_LABELS[this.provider]}. Start a new chat to use another provider.`;
        emit({ type: "item.completed", item: { id: newItemId("n"), kind: "notice", level: "error", text } });
        return { status: "failed", error: text };
      }
      selection = { ...selection, model: wanted.name };
    }
    this.interrupting = false;
    this.questions = new QuestionBox(emit);
    return new Promise<TurnOutcome>((resolve, reject) => {
      this.turn = { id: null, emit, resolve, items: new Map() };
      const started = text === COMPACT_COMMAND
        ? this.peer.request("thread/compact/start", { threadId: this.threadId })
        : this.peer.request("turn/start", {
            ...turnStartParams(this.threadId, text, selection, this.policy.full),
            ...(this.policy.readOnly ? { sandboxPolicy: { type: "readOnly", networkAccess: false } } : {}),
          });
      started
        .then((result) => {
          const record = (result ?? {}) as { turn?: { id?: string }; turnId?: string };
          if (this.turn) this.turn.id ??= record.turn?.id ?? record.turnId ?? null;
        })
        .catch((error: Error) => {
          this.turn = null;
          this.questions = null;
          reject(error);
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
    const done = new Promise<void>((resolve) => {
      const previous = turn.resolve;
      turn.resolve = (outcome) => {
        previous(outcome);
        resolve();
      };
    });
    try {
      await this.peer.request("turn/interrupt", { threadId: this.threadId, turnId: turn.id });
    } catch {
      // The child is gone or never got the turn: finish it ourselves.
      this.finish({ status: "interrupted" });
    }
    // The server acknowledges with `turn/completed{interrupted}`; a Codex
    // that never sends it must not hang the chat.
    await Promise.race([done, new Promise<void>((resolve) => setTimeout(resolve, 5000))]);
    this.finish({ status: "interrupted" });
  }

  async close(): Promise<void> {
    if (this.policy.readOnly) this.finish({ status: "interrupted" });
    else if (this.turn) await this.interrupt();
    this.closed = true;
    try {
      this.child.stdin?.end();
    } catch {
      // Already closed.
    }
    await killTree(this.child);
  }

  // -------------------------------------------------------------------
  // Notifications and requests from the server

  private toItem(raw: ThreadItem, completed: boolean): Item | null {
    const id = raw.id ?? newItemId("x");
    switch (raw.type) {
      case "agentMessage":
        return { id, kind: "assistant", text: raw.text ?? "" };
      case "reasoning": {
        const summary = Array.isArray(raw.summary) ? raw.summary.join("\n") : (raw.summary ?? "");
        const content = Array.isArray(raw.content) ? (raw.content as unknown[]).filter((part) => typeof part === "string").join("\n") : "";
        return { id, kind: "reasoning", text: summary || content || (raw.text ?? "") };
      }
      case "commandExecution": {
        const command = Array.isArray(raw.command) ? raw.command.join(" ") : (raw.command ?? "");
        return {
          id,
          kind: "tool",
          name: "commandExecution",
          title: "Run",
          detail: summarizeInput(command),
          ...(raw.aggregatedOutput ? { output: truncateDetail(raw.aggregatedOutput) } : {}),
          status: !completed ? "running" : raw.status === "failed" || (typeof raw.exitCode === "number" && raw.exitCode !== 0) ? "failed" : "done",
        };
      }
      case "fileChange": {
        const paths = (raw.changes ?? []).map((change) => change.path).filter((path): path is string => !!path);
        return {
          id,
          kind: "tool",
          name: "fileChange",
          title: "Edit",
          detail: paths.length ? summarizeInput(paths.join(", ")) : undefined,
          status: !completed ? "running" : raw.status === "failed" || raw.status === "declined" ? "failed" : "done",
        };
      }
      case "mcpToolCall": {
        const resultText = raw.error ? errorText(raw.error) : raw.result !== undefined ? safeStringify(raw.result) : undefined;
        return {
          id,
          kind: "tool",
          name: `mcp__${raw.server ?? "mcp"}__${raw.tool ?? "tool"}`,
          title: raw.tool ?? "tool",
          detail: summarizeInput(raw.arguments),
          ...(resultText ? { output: truncateDetail(resultText) } : {}),
          status: !completed ? "running" : raw.error || raw.status === "failed" ? "failed" : "done",
        };
      }
      case "webSearch":
        return { id, kind: "tool", name: "webSearch", title: "Search", detail: raw.query, status: completed ? "done" : "running" };
      case "contextCompaction":
        return completed ? { id, kind: "notice", level: "info", text: "Context compacted" } : null;
      case "error":
        return { id, kind: "notice", level: "error", text: raw.message ?? errorText(raw.error) ?? "Codex reported an error" };
      default:
        return null;
    }
  }

  private onNotification(method: string, params: unknown): void {
    const turn = this.turn;
    if (method === "thread/compacted" || ((method === "item/started" || method === "item/completed")
      && ((params ?? {}) as ItemNotification).item?.type === "contextCompaction")) {
      this.contextCompacted = true;
    }
    switch (method) {
      case "item/started": {
        const item = turn && this.toItem(((params ?? {}) as ItemNotification).item ?? {}, false);
        if (!turn || !item) return;
        turn.items.set(item.id, item);
        turn.emit({ type: "item.started", item });
        return;
      }
      case "item/completed": {
        const item = turn && this.toItem(((params ?? {}) as ItemNotification).item ?? {}, true);
        if (!turn || !item) return;
        turn.items.delete(item.id);
        turn.emit({ type: "item.completed", item });
        return;
      }
      case "item/agentMessage/delta":
      case "item/reasoning/textDelta":
      case "item/reasoning/summaryTextDelta": {
        const { itemId, delta } = (params ?? {}) as DeltaNotification;
        if (!turn || !itemId || !delta) return;
        if (!turn.items.has(itemId)) {
          const item: Item = method === "item/agentMessage/delta" ? { id: itemId, kind: "assistant", text: "" } : { id: itemId, kind: "reasoning", text: "" };
          turn.items.set(itemId, item);
          turn.emit({ type: "item.started", item });
        }
        turn.emit({ type: "item.delta", itemId, text: delta });
        return;
      }
      case "turn/started": {
        // A compaction's reply carries no turn id; interrupting it needs one.
        if (turn) turn.id ??= ((params ?? {}) as TurnCompleted).turn?.id ?? null;
        return;
      }
      case "thread/tokenUsage/updated": {
        const { total, last } = ((params ?? {}) as TokenUsageUpdated).tokenUsage ?? {};
        const sum = total?.totalTokens ?? 0;
        // Outside a turn it is a resumed thread restating its past.
        const repeated = sum === this.totalTokens;
        this.totalTokens = sum;
        if (!turn || !last || repeated) return;
        const cached = last.cachedInputTokens ?? 0;
        turn.emit({ type: "usage", usage: { context: last.totalTokens ?? 0, input: Math.max(0, (last.inputTokens ?? 0) - cached), cached, output: last.outputTokens ?? 0 },
          reported: { inputTokens: last.inputTokens, cachedInputTokens: last.cachedInputTokens, outputTokens: last.outputTokens, reasoningOutputTokens: last.reasoningOutputTokens } });
        return;
      }
      case "turn/completed": {
        const { turn: info } = (params ?? {}) as TurnCompleted;
        if (!turn) return;
        const status = info?.status;
        if (status === "interrupted" || this.interrupting) this.finish({ status: "interrupted" });
        else if (status === "failed") {
          const error = errorText(info?.error) ?? "Codex turn failed";
          turn.emit({ type: "item.completed", item: { id: newItemId("n"), kind: "notice", level: "error", text: error } });
          this.finish({ status: "failed", error });
        } else this.finish({ status: "completed" });
        return;
      }
      case "error": {
        const { error, willRetry } = (params ?? {}) as ErrorNotification;
        if (!turn || willRetry) return;
        const text = errorText(error) ?? "Codex reported an error";
        turn.emit({ type: "item.completed", item: { id: newItemId("n"), kind: "notice", level: "error", text } });
        return;
      }
      case "item/tool/requestUserInput/answered": {
        // Codex resolved the question itself: the card goes away.
        this.questions?.cancelAll();
        return;
      }
      default:
        return;
    }
  }

  private async onRequest(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "item/commandExecution/requestApproval":
      case "item/fileChange/requestApproval":
      case "item/fileRead/requestApproval":
        // Never expected with approvalPolicy "never"; answered at once so nothing hangs.
        return { decision: this.policy.full ? "accept" : "decline" };
      case "item/tool/requestUserInput":
        return this.askUser((params ?? {}) as UserInputRequest);
      default:
        throw new RpcError({ code: -32601, message: `Unsupported request ${method}` });
    }
  }

  private async askUser(request: UserInputRequest): Promise<unknown> {
    const questions: Question[] = (request.questions ?? []).map((entry, index) => ({
      id: entry.id ?? String(index),
      header: (entry.header ?? "").slice(0, 12),
      question: entry.question ?? "",
      options: (entry.options ?? []).map((option) => ({ label: option.label ?? "", description: option.description ?? "" })),
      multiSelect: false,
      allowOther: entry.isOther !== false,
      secret: entry.isSecret === true,
    }));
    const box = this.questions;
    const empty = { answers: Object.fromEntries(questions.map((question) => [question.id, { answers: [] }])) };
    if (!box || questions.length === 0) return empty;
    const response = await box.ask(questions);
    if (response === "skip" || response === "cancel") return empty;
    return {
      answers: Object.fromEntries(questions.map((question) => [question.id, { answers: response.answers[question.id] ?? [] }])),
    };
  }
}

function safeStringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export class CodexHarness implements Harness {
  readonly id = "codex" as const;
  private readonly version: string;
  private readonly policy: Policy = { full: true };

  constructor(version = "0.0.0") {
    this.version = version;
  }

  async probe(env: HostEnv, signal: AbortSignal): Promise<HarnessInfo> {
    const label = HARNESS_LABELS.codex;
    const binary = resolveBinary("codex", env);
    if (!binary) return { id: this.id, label, status: "not-installed", detail: "Install Codex, then reopen the picker", models: [] };

    const child = spawnAppServer(binary, process.cwd(), env.env, null);
    const peer = new JsonRpcPeer(child);
    const timer = setTimeout(() => void killTree(child), PROBE_TIMEOUT_MS);
    const onAbort = () => void killTree(child);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const { version } = await initialize(peer, this.version);
      const outdated = version && compareVersions(version, MIN_VERSION) < 0 ? `Update Codex (${version} is older than ${MIN_VERSION})` : undefined;
      const account = (await peer.request("account/read", { refreshToken: false })) as { account?: unknown; requiresOpenaiAuth?: boolean };
      if (!account.account && account.requiresOpenaiAuth) {
        return { id: this.id, label, status: "signed-out", detail: "Run `codex login` in a terminal", version, models: [] };
      }
      const list = (await peer.request("model/list", {})) as { data?: CodexModelRow[] };
      return { id: this.id, label, status: "ready", detail: outdated, version, ...codexModels(list.data ?? []) };
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      if (/log ?in|not authenticated|unauthori[sz]ed/i.test(message)) {
        return { id: this.id, label, status: "signed-out", detail: "Run `codex login` in a terminal", models: [] };
      }
      return { id: this.id, label, status: "ready", detail: /exited/i.test(message) ? undefined : message, models: STATIC_MODELS, defaultModel: STATIC_MODELS[0]!.id };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      void killTree(child);
    }
  }

  async open(options: OpenOptions): Promise<HarnessSession> {
    const binary = resolveBinary("codex", options.env);
    if (!binary) throw new Error("Codex is not installed");
    if (!this.policy.full) {
      options.emit({
        type: "item.completed",
        item: { id: newItemId("n"), kind: "notice", level: "info", text: "Your organization doesn't allow full access. Some actions will be blocked." },
      });
    }
    return CodexSession.start(options, this.policy, binary, this.version);
  }
}

const LOCAL_LABELS: Record<LocalProvider, string> = { ollama: "Ollama", lmstudio: "LM Studio" };

/** Short GET for the probes; null when the server does not answer. */
async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  try {
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

function ollamaBase(env: HostEnv): string {
  const host = (env.env.OLLAMA_HOST ?? process.env.OLLAMA_HOST ?? "").trim();
  if (!host) return "http://127.0.0.1:11434";
  const url = /^https?:\/\//.test(host) ? host : `http://${host}`;
  // 0.0.0.0 is a bind address, not somewhere to connect.
  return url.replace(/\/$/, "").replace("//0.0.0.0", "//127.0.0.1");
}

/** Codex over a local server (Ollama, LM Studio): the Codex harness with a built-in open-source provider. */
export class LocalHarness implements Harness {
  readonly id = "local" as const;
  private readonly version: string;
  private readonly policy: Policy = { full: true };

  constructor(version = "0.0.0") {
    this.version = version;
  }

  async probe(env: HostEnv, signal: AbortSignal): Promise<HarnessInfo> {
    const label = HARNESS_LABELS.local;
    if (!resolveBinary("codex", env)) return { id: this.id, label, status: "not-installed", detail: "Needs the Codex CLI", models: [] };
    const [ollama, lmstudio] = await Promise.all([
      getJson(`${ollamaBase(env)}/api/tags`, signal) as Promise<{ models?: { name?: string }[] } | null>,
      getJson("http://127.0.0.1:1234/v1/models", signal) as Promise<{ data?: { id?: string }[] } | null>,
    ]);
    const models = [
      ...(ollama?.models ?? []).flatMap((row) => (row.name ? [{ id: `ollama/${row.name}`, label: `${row.name} · Ollama` }] : [])),
      ...(lmstudio?.data ?? []).flatMap((row) => (row.id ? [{ id: `lmstudio/${row.id}`, label: `${row.id} · LM Studio` }] : [])),
    ];
    if (!models.length) {
      const running = ollama || lmstudio;
      return { id: this.id, label, status: "error", detail: running ? "No models installed. Pull one, e.g. qwen3-coder" : "Start Ollama or LM Studio", models: [] };
    }
    return { id: this.id, label, status: "ready", detail: "Tool use needs a model that supports tools (e.g. qwen3-coder, gpt-oss)", models, defaultModel: models[0]!.id };
  }

  async open(options: OpenOptions): Promise<HarnessSession> {
    const binary = resolveBinary("codex", options.env);
    if (!binary) throw new Error("Codex is not installed");
    const parsed = parseLocalModel(options.model);
    if (!parsed) throw new Error(`Unknown local model "${options.model}"`);
    return CodexSession.start(options, this.policy, binary, this.version, parsed.provider);
  }
}
