/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Claude Code through the Agent SDK, pointed at the user's own `claude`.
// One long-lived `query()` per live session: its prompt is a queue that
// `send` pushes to, and a single pump reads every message the CLI emits
// and folds it into the running turn. Interrupt closes the query — the
// next send re-opens it from the session id we chose up front.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { query } from "@anthropic-ai/claude-agent-sdk";

import { COMPACT_AT, COMPACT_COMMAND, HARNESS_LABELS } from "../protocol";
import { compareVersions, guardReviewChild, parseVersion, resolveBinary, resolveClaudeExecutable, runOnce } from "./env";
import { QuestionBox, collectResult, newItemId, summarizeInput, toolTitle, truncateDetail } from "./harness";
import { ITEM_TEXT_MAX } from "../reduce";

import type {
  CanUseTool,
  EffortLevel,
  HookCallback,
  HookJSONOutput,
  Options,
  PermissionMode,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { HarnessInfo, Item, Question, RequestResponse } from "../protocol";
import type { HostEnv } from "./env";
import type { Emit, Harness, HarnessSession, OpenOptions, ResumeCursor, TurnModel, TurnOutcome } from "./harness";

const MIN_VERSION = "2.0.0";
const PROBE_TIMEOUT_MS = 25_000;

/** What the picker shows when the CLI is there but the probe could not ask it. */
const STATIC_MODELS = [
  { id: "claude-fable-5-1", label: "Fable 5.1" },
  { id: "opus", label: "Opus 5" },
  { id: "sonnet", label: "Sonnet 5" },
];

/** The rows the CLI reports, as far as the picker reads them. */
export type ClaudeModelRow = {
  value: string;
  displayName: string;
  resolvedModel?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: EffortLevel[];
};

/**
 * "Fable 5.1", "Opus 5", "Haiku 4.5": family and version from the wire id
 * (`claude-fable-5-1`, `claude-haiku-4-5-20251001`), which is what a video
 * editor recognises. The CLI's own labels ("Default (recommended)", "Opus
 * (1M context)") are kept only where the id has no version to read.
 */
export function claudeModelLabel(row: ClaudeModelRow): string {
  const wire = (row.resolvedModel ?? row.value).replace(/\[[^\]]*\]$/, "");
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?$/i.exec(wire);
  if (!match) return row.displayName;
  const family = match[1]![0]!.toUpperCase() + match[1]!.slice(1).toLowerCase();
  return `${family} ${match[2]}${match[3] ? `.${match[3]}` : ""}`;
}

/**
 * The picker's list: one row per model, in the CLI's order. Aliases that
 * resolve to the same model (`default` and `opus[1m]`) collapse into the
 * first named one, and the default is whichever row `default` resolves to.
 */
export function claudeModels(rows: ClaudeModelRow[]): Pick<HarnessInfo, "models" | "defaultModel"> {
  const byResolved = new Map<string, HarnessInfo["models"][number]>();
  let defaultResolved: string | undefined;
  for (const row of rows) {
    const resolved = row.resolvedModel ?? row.value;
    if (row.value === "default") {
      defaultResolved = resolved;
      if (byResolved.has(resolved) || rows.some((other) => other !== row && (other.resolvedModel ?? other.value) === resolved)) continue;
    }
    if (!byResolved.has(resolved)) {
      const efforts = row.supportsEffort ? row.supportedEffortLevels : undefined;
      byResolved.set(resolved, { id: row.value, label: claudeModelLabel(row), ...(efforts ? { efforts } : {}) });
    }
  }
  const models = [...byResolved.values()];
  const defaultModel = (defaultResolved && byResolved.get(defaultResolved)?.id) ?? models[0]?.id;
  return { models, defaultModel };
}

/** Which permission mode chats may use: bypass, unless a policy said no (§5.4). */
type Policy = { mode: PermissionMode };

/** An async iterable that `send` feeds and the SDK drains. */
class Queue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: ((result: IteratorResult<T>) => void)[] = [];
  private ended = false;

  push(item: T): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: item, done: false });
    else this.items.push(item);
  }

  end(): void {
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined as T, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item !== undefined) return Promise.resolve({ value: item, done: false });
        if (this.ended) return Promise.resolve({ value: undefined as T, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

const NEVER: AsyncIterable<SDKUserMessage> = {
  [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
};

function childEnv(host: HostEnv, version: string): Record<string, string> {
  return {
    ...host.env,
    CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
    CLAUDE_AGENT_SDK_CLIENT_APP: `diffusion-studio/${version}`,
  };
}

/** A day, in the seconds the SDK counts hook timeouts in: a question waits as long as the user does. */
const QUESTION_TIMEOUT_S = 24 * 60 * 60;

/** The tool whose call is the one thing an agent may wait on. */
const ASK_USER_QUESTION = "AskUserQuestion";

const SIGN_IN_HINT = "Run `claude auth login` in a terminal";

/** What the CLI says when it has no usable login: the expired-OAuth message among them. */
export function isAuthFailure(text: string): boolean {
  return /failed to authenticate|oauth|not (?:logged|signed) in|log ?in|unauthori[sz]ed|authentication/i.test(text);
}

/**
 * `claude auth status` prints `{ "loggedIn": false, "authMethod": "none", … }`.
 * Null when the command is missing (an older CLI) or says nothing useful,
 * in which case the session decides on its first request.
 */
async function loggedIn(binary: string, env: HostEnv): Promise<boolean | null> {
  const output = await runOnce(binary, ["auth", "status"], env, 8000);
  if (!output) return null;
  try {
    const parsed = JSON.parse(output.slice(output.indexOf("{"))) as { loggedIn?: unknown };
    return typeof parsed.loggedIn === "boolean" ? parsed.loggedIn : null;
  } catch {
    const match = /"loggedIn"\s*:\s*(true|false)/.exec(output);
    return match ? match[1] === "true" : null;
  }
}

/** The errors that mean "bypass is not allowed here", and nothing else. */
export function isBypassRefused(text: string): boolean {
  return /(bypass|dangerously-skip-permissions|skip.?permissions)/i.test(text) && /(disabled|not allowed|cannot|forbidden|policy|root|sudo|managed)/i.test(text);
}

type Turn = {
  emit: Emit;
  resolve(outcome: TurnOutcome): void;
  text: string;
  images?: string[];
  /** Open text / thinking items, oldest first, waiting for their final block. */
  openText: string[];
  openThinking: string[];
  /** Stream index → item id for the message being streamed. */
  blocks: Map<number, string>;
  /** What has streamed into each open text / thinking item, by id. */
  streamed: Map<string, string>;
  tools: Map<string, Extract<Item, { kind: "tool" }>>;
  /** The prompt of the request being streamed; its output count arrives at the end. */
  prompt: { input: number; cached: number; knownInput?: boolean; previousOutput?: number };
  compacted: boolean;
};

class ClaudeSession implements HarnessSession {
  readonly resume: ResumeCursor;
  private readonly options: OpenOptions;
  private readonly claudePath: string;
  private readonly policy: Policy;
  private readonly version: string;
  private readonly sessionId: string;
  private q: Query | null = null;
  private queue: Queue<SDKUserMessage> | null = null;
  private pump: Promise<void> | null = null;
  private model: string;
  private effort?: EffortLevel;
  private turn: Turn | null = null;
  private questions: QuestionBox | null = null;
  private interrupting = false;
  private initialized = false;
  private stderr = "";
  private contextCompacted = false;
  /** Set once the resume cursor points at a session the CLI has written. */
  private started: boolean;

  constructor(options: OpenOptions, claudePath: string, policy: Policy, version: string) {
    this.options = options;
    this.claudePath = claudePath;
    this.policy = policy;
    this.version = version;
    this.model = options.model;
    this.effort = options.effort as EffortLevel | undefined;
    const resumed = options.resume && "claude" in options.resume ? options.resume.claude.sessionId : null;
    this.sessionId = resumed ?? randomUUID();
    this.started = resumed !== null;
    this.resume = { claude: { sessionId: this.sessionId } };
  }

  get retainsReviewContext(): boolean {
    return this.q !== null && !this.contextCompacted;
  }

  private open(model: string): void {
    const queue = new Queue<SDKUserMessage>();
    this.queue = queue;
    this.model = model;
    this.initialized = false;
    this.stderr = "";
    const mcp = this.options.mcp;
    const bypass = this.policy.mode === "bypassPermissions";
    const options: Options = {
      cwd: this.options.cwd,
      model,
      ...(this.effort ? { effort: this.effort } : {}),
      pathToClaudeCodeExecutable: this.claudePath,
      permissionMode: this.policy.mode,
      disallowedTools: ["Agent", "Task"],
      ...(bypass ? { allowDangerouslySkipPermissions: true } : {}),
      ...(this.started ? { resume: this.sessionId } : { sessionId: this.sessionId }),
      includePartialMessages: true,
      settingSources: ["user", "project", "local"],
      systemPrompt: { type: "preset", preset: "claude_code", append: this.options.instructions },
      ...(this.options.textOnly
        ? { tools: [], settings: JSON.stringify({ disableAllHooks: true }), strictMcpConfig: true, persistSession: false, settingSources: ["user"] as const satisfies Options["settingSources"], systemPrompt: this.options.instructions }
        : {}),
      mcpServers: mcp ? { [mcp.name]: { type: "http", url: mcp.url } } : {},
      // Under bypassPermissions the CLI approves every call before
      // `canUseTool` is consulted, so a question would run with no answers
      // and return nothing. A PreToolUse hook runs first in every mode: it
      // shows the card and hands the answers back as the tool's input.
      hooks: { PreToolUse: [{ matcher: ASK_USER_QUESTION, hooks: [this.preToolUse], timeout: QUESTION_TIMEOUT_S }] },
      canUseTool: this.canUseTool,
      // First, so what the user exported themselves wins. Neither stops a manual /compact.
      env: { ...(this.options.autoCompact ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(COMPACT_AT) } : { DISABLE_AUTO_COMPACT: "1" }), ...childEnv(this.options.env, this.version), CLAUDE_CODE_ENABLE_ASK_USER_QUESTION_TOOL: "1" },
      stderr: (data) => {
        this.stderr = (this.stderr + data).slice(-8192);
      },
    };
    if (this.options.textOnly) {
      options.spawnClaudeCodeProcess = ({ command, args, cwd, env }) => {
        const child = spawn(command, args, { cwd, env, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "ignore"] });
        guardReviewChild(child, this.options.signal);
        return child;
      };
    }
    const q = query({ prompt: queue, options });
    this.q = q;
    this.started = true;
    this.pump = this.run(q);
  }

  private async run(q: Query): Promise<void> {
    let failure: Error | null = null;
    try {
      for await (const message of q) {
        if (this.q !== q) break;
        this.dispatch(message);
      }
    } catch (error) {
      failure = error as Error;
    }
    if (this.q === q) {
      this.q = null;
      this.queue = null;
    }
    const turn = this.turn;
    if (!turn) return;
    // A refused bypass shows up as a dead process before init: retry the
    // same turn once with the next mode down, and say so in the chat.
    if (failure && !this.initialized && !this.interrupting && this.tightenPolicy()) {
      turn.emit({
        type: "item.completed",
        item: { id: newItemId("n"), kind: "notice", level: "info", text: "Your organization doesn't allow full access. Some actions will be blocked." },
      });
      this.open(this.model);
      this.queue!.push(this.userMessage(turn.text, turn.images));
      return;
    }
    this.finish(this.interrupting ? { status: "interrupted" } : { status: "failed", error: failure?.message ?? "Claude Code exited" });
  }

  /** Steps the policy down when the CLI refused bypass; false when there is nothing left to try. */
  private tightenPolicy(): boolean {
    if (!isBypassRefused(this.stderr)) return false;
    if (this.policy.mode === "bypassPermissions") this.policy.mode = "auto";
    else if (this.policy.mode === "auto") this.policy.mode = "default";
    else return false;
    return true;
  }

  private userMessage(text: string, images?: string[]): SDKUserMessage {
    const content = images?.length ? [
      { type: "text" as const, text },
      ...images.map(data => ({ type: "image", source: { type: "base64", media_type: "image/png", data } } as const)),
    ] : text;
    return { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: this.sessionId };
  }

  async send(text: string, selection: TurnModel, emit: Emit): Promise<TurnOutcome> {
    if (this.turn) throw new Error("A turn is already running");
    this.interrupting = false;
    const { model } = selection;
    // The host validates selections against the SDK's supportedEffortLevels.
    const effort = selection.effort as EffortLevel | undefined;
    if (!this.q) {
      this.effort = effort;
      this.open(model);
    } else {
      if (model !== this.model) {
        await this.q.setModel(model);
        this.model = model;
      }
      if (effort !== this.effort) {
        await this.q.applyFlagSettings({ effortLevel: effort ?? null });
        this.effort = effort;
      }
    }
    this.questions = new QuestionBox(emit);
    return new Promise<TurnOutcome>((resolve) => {
      this.turn = { emit, resolve, text, images: selection.images, openText: [], openThinking: [], blocks: new Map(), streamed: new Map(), tools: new Map(), prompt: { input: 0, cached: 0 }, compacted: false };
      this.queue!.push(this.userMessage(text, selection.images));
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
    this.interrupting = true;
    this.questions?.cancelAll();
    const q = this.q;
    this.q = null;
    this.queue = null;
    q?.close();
    await this.pump?.catch(() => {});
    this.finish({ status: "interrupted" });
  }

  async close(): Promise<void> {
    await this.interrupt();
  }

  // -------------------------------------------------------------------
  // Permissions and questions

  /** The question, asked before the tool runs (see `open`); every other tool passes through. */
  private readonly preToolUse: HookCallback = async (input, _toolUseId, { signal }): Promise<HookJSONOutput> => {
    if (input.hook_event_name !== "PreToolUse" || input.tool_name !== ASK_USER_QUESTION) return {};
    const result = await this.askUser((input.tool_input ?? {}) as Record<string, unknown>, signal);
    if (result.behavior === "allow") {
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: result.updatedInput } };
    }
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: result.message } };
  };

  /** Only reached outside bypass mode (§5.4): the question is the hook's; anything else is denied. */
  private readonly canUseTool: CanUseTool = async (toolName, input, { signal }) => {
    if (toolName === ASK_USER_QUESTION) return this.askUser(input, signal);
    if (this.policy.mode !== "bypassPermissions") {
      return { behavior: "deny", message: "Your organization doesn't allow full access; this action was blocked." };
    }
    return { behavior: "allow", updatedInput: input };
  };

  private async askUser(input: Record<string, unknown>, signal: AbortSignal): Promise<PermissionResult> {
    const raw = Array.isArray(input.questions) ? (input.questions as Record<string, unknown>[]) : [];
    const questions: Question[] = raw.map((entry) => ({
      id: String(entry.question ?? ""),
      header: String(entry.header ?? "").slice(0, 12),
      question: String(entry.question ?? ""),
      options: Array.isArray(entry.options)
        ? (entry.options as Record<string, unknown>[]).map((option) => ({
            label: String(option.label ?? ""),
            description: String(option.description ?? ""),
          }))
        : [],
      multiSelect: entry.multiSelect === true,
      allowOther: true,
      secret: false,
    }));
    const box = this.questions;
    if (!box || questions.length === 0) {
      return { behavior: "deny", message: "The question could not be shown. Proceed with your best judgement." };
    }
    const response = await box.ask(questions, signal);
    if (response === "skip") return { behavior: "deny", message: "The user skipped the question. Proceed with your best judgement." };
    if (response === "cancel") return { behavior: "deny", message: "The user stopped the turn." };
    const answers: Record<string, string> = {};
    for (const question of questions) {
      const chosen = response.answers[question.id];
      if (chosen && chosen.length) answers[question.id] = chosen.join(", ");
    }
    return { behavior: "allow", updatedInput: { questions: input.questions, answers } };
  }

  // -------------------------------------------------------------------
  // SDK messages → events

  private dispatch(message: SDKMessage): void {
    const turn = this.turn;
    if (message.type === "system" && message.subtype === "init") {
      this.initialized = true;
      return;
    }
    if ("parent_tool_use_id" in message && message.parent_tool_use_id) return;
    if (message.type === "system" && message.subtype === "compact_boundary") this.contextCompacted = true;
    if (!turn) return;

    switch (message.type) {
      case "system": {
        if (message.subtype !== "compact_boundary") return;
        turn.compacted = true;
        const { pre_tokens: before, post_tokens: after } = message.compact_metadata;
        const text = `Context compacted: ${Math.round(before / 1000)}K${after === undefined ? "" : ` → ${Math.round(after / 1000)}K`} tokens`;
        turn.emit({ type: "item.completed", item: { id: newItemId("n"), kind: "notice", level: "info", text } });
        if (after !== undefined) turn.emit({ type: "usage", usage: { context: after, input: 0, cached: 0, output: 0 }, reported: null });
        return;
      }

      case "stream_event": {
        const event = message.event;
        if (event.type === "message_start") {
          turn.blocks.clear();
          const usage = event.message.usage;
          turn.prompt = { knownInput: true, input: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0), cached: usage.cache_read_input_tokens ?? 0 };
        } else if (event.type === "message_delta") {
          const { input, cached, previousOutput } = turn.prompt;
          const output = event.usage.output_tokens;
          // message_delta contains this message's cumulative output; a repeated update is not another request.
          if (previousOutput !== undefined && output <= previousOutput) return;
          const first = previousOutput === undefined;
          const delta = output - (previousOutput ?? 0);
          turn.prompt.previousOutput = output;
          turn.emit({ type: "usage", usage: { context: input + cached + output, input: first ? input : 0, cached: first ? cached : 0, output: delta },
            reported: { inputTokens: turn.prompt.knownInput ? (first ? input + cached : 0) : undefined, cachedInputTokens: turn.prompt.knownInput ? (first ? cached : 0) : undefined, outputTokens: delta } });
        } else if (event.type === "content_block_start") {
          const block = event.content_block;
          if (block.type === "text") {
            const id = newItemId("a");
            turn.blocks.set(event.index, id);
            turn.openText.push(id);
            turn.emit({ type: "item.started", item: { id, kind: "assistant", text: "" } });
          } else if (block.type === "thinking") {
            const id = newItemId("r");
            turn.blocks.set(event.index, id);
            turn.openThinking.push(id);
            turn.emit({ type: "item.started", item: { id, kind: "reasoning", text: "" } });
          } else if (block.type === "tool_use") {
            const item: Extract<Item, { kind: "tool" }> = { id: block.id, kind: "tool", name: block.name, title: toolTitle(block.name), status: "running" };
            turn.tools.set(block.id, item);
            turn.emit({ type: "item.started", item });
          }
        } else if (event.type === "content_block_delta") {
          const id = turn.blocks.get(event.index);
          if (!id) return;
          const delta = event.delta.type === "text_delta" ? event.delta.text : event.delta.type === "thinking_delta" ? event.delta.thinking : null;
          if (delta === null || delta === "") return;
          const previous = turn.streamed.get(id) ?? "";
          const room = ITEM_TEXT_MAX - previous.length;
          if (room <= 0) return;
          const piece = delta.slice(0, room);
          turn.streamed.set(id, previous + piece);
          if (piece) turn.emit({ type: "item.delta", itemId: id, text: piece });
        }
        return;
      }

      case "assistant": {
        // An API failure arrives as an assistant message carrying the error
        // text; the `result` that follows reports it once, as a notice.
        if (message.error) return;
        for (const block of message.message.content) {
          // The final block is the record; what streamed stands in when the
          // final block comes back empty (thinking the model keeps to itself
          // arrives as a signed block with no text).
          if (block.type === "text") {
            const id = turn.openText.shift() ?? newItemId("a");
            turn.emit({ type: "item.completed", item: { id, kind: "assistant", text: block.text || turn.streamed.get(id) || "" } });
            turn.streamed.delete(id);
          } else if (block.type === "thinking") {
            const id = turn.openThinking.shift() ?? newItemId("r");
            turn.emit({ type: "item.completed", item: { id, kind: "reasoning", text: block.thinking || turn.streamed.get(id) || "" } });
            turn.streamed.delete(id);
          } else if (block.type === "tool_use") {
            const item: Extract<Item, { kind: "tool" }> = {
              ...(turn.tools.get(block.id) ?? { id: block.id, kind: "tool", name: block.name, title: toolTitle(block.name), status: "running" }),
              detail: summarizeInput(block.input),
            };
            turn.tools.set(block.id, item);
            turn.emit({ type: "item.started", item });
          }
        }
        return;
      }

      case "user": {
        const content = message.message.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (block.type !== "tool_result") continue;
          const started = turn.tools.get(block.tool_use_id);
          if (!started) continue;
          const result = typeof block.content === "string"
            ? { ...(block.content ? { output: truncateDetail(block.content) } : {}) }
            : collectResult(block.content ?? []);
          const item: Extract<Item, { kind: "tool" }> = {
            ...started,
            status: block.is_error ? "failed" : "done",
            ...result,
          };
          turn.tools.delete(block.tool_use_id);
          turn.emit({ type: "item.completed", item });
        }
        return;
      }

      case "result": {
        for (const denial of message.permission_denials ?? []) {
          turn.emit({
            type: "item.completed",
            item: { id: newItemId("n"), kind: "notice", level: "info", text: `Blocked: ${toolTitle(denial.tool_name)}${summarizeInput(denial.tool_input) ? ` · ${summarizeInput(denial.tool_input)}` : ""}` },
          });
        }
        if (message.subtype === "success" && !message.is_error) {
          // A refused /compact ("Not enough messages…") only says so here.
          if (turn.text === COMPACT_COMMAND && !turn.compacted && message.result) {
            turn.emit({ type: "item.completed", item: { id: newItemId("n"), kind: "notice", level: "info", text: message.result } });
          }
          this.finish({ status: "completed" });
        } else {
          const errors = (message as { errors?: string[] }).errors;
          const raw = message.subtype === "success" ? message.result : errors?.join("\n") || message.subtype.replace(/_/g, " ");
          // An expired login reads as a plain API error; say what to do about it.
          const text = isAuthFailure(raw) ? `Claude Code is signed out. ${SIGN_IN_HINT}, then send again.` : raw;
          turn.emit({ type: "item.completed", item: { id: newItemId("n"), kind: "notice", level: "error", text } });
          this.finish({ status: "failed", error: text });
        }
        return;
      }

      default:
        return;
    }
  }
}

export class ClaudeHarness implements Harness {
  readonly id = "claude" as const;
  private readonly version: string;
  /** Remembered while the host runs: once a policy refused bypass, every chat starts lower. */
  private readonly policy: Policy = { mode: "bypassPermissions" };

  constructor(version = "0.0.0") {
    this.version = version;
  }

  async probe(env: HostEnv, signal: AbortSignal): Promise<HarnessInfo> {
    const label = HARNESS_LABELS.claude;
    const binary = resolveBinary("claude", env);
    if (!binary) {
      return { id: this.id, label, status: "not-installed", detail: "Install Claude Code, then reopen the picker", models: [] };
    }
    const version = parseVersion(await runOnce(binary, ["--version"], env));
    const outdated = version && compareVersions(version, MIN_VERSION) < 0 ? `Update Claude Code (${version} is older than ${MIN_VERSION})` : undefined;
    if ((await loggedIn(binary, env)) === false) {
      return { id: this.id, label, status: "signed-out", detail: SIGN_IN_HINT, version, models: [] };
    }
    const path = resolveClaudeExecutable(binary);

    let models = STATIC_MODELS;
    let defaultModel: string | undefined = STATIC_MODELS[0]!.id;
    let detail = outdated;
    const q = query({
      prompt: NEVER,
      options: {
        pathToClaudeCodeExecutable: path,
        persistSession: false,
        strictMcpConfig: true,
        mcpServers: {},
        settingSources: ["user"],
        settings: JSON.stringify({ disableAllHooks: true }),
        env: childEnv(env, this.version),
      },
    });
    try {
      const init = await withTimeout(q.initializationResult(), PROBE_TIMEOUT_MS, signal);
      const listed = claudeModels(init.models);
      if (listed.models.length) {
        models = listed.models;
        defaultModel = listed.defaultModel;
      }
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      if (isAuthFailure(message)) {
        return { id: this.id, label, status: "signed-out", detail: SIGN_IN_HINT, version, models: [] };
      }
      // The binary is there; whatever went wrong will show on the first send.
      detail ??= /timed out/i.test(message) ? undefined : message;
    } finally {
      q.close();
    }
    return { id: this.id, label, status: "ready", detail, version, models, defaultModel };
  }

  async open(options: OpenOptions): Promise<HarnessSession> {
    const binary = resolveBinary("claude", options.env);
    if (!binary) throw new Error("Claude Code is not installed");
    if (this.policy.mode !== "bypassPermissions") {
      options.emit({
        type: "item.completed",
        item: { id: newItemId("n"), kind: "notice", level: "info", text: "Your organization doesn't allow full access. Some actions will be blocked." },
      });
    }
    return new ClaudeSession(options, resolveClaudeExecutable(binary), options.textOnly ? { mode: "default" } : this.policy, this.version);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    }, { once: true });
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
