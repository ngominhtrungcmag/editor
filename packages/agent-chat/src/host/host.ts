/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The host owns every chat: its summary and transcript, the harness
// session behind it (at most one, closed after ten idle minutes), the
// turn that is running and the question it may be waiting on. Clients
// are views: they open a chat for a snapshot and then get its events,
// and they can come and go at any time without disturbing a turn.

import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { emptyTranscript, isPersistedEvent, reduce, truncateItemImages, truncateItemText, ITEM_TEXT_MAX } from "../reduce";
import { HARNESS_IDS, HARNESS_LABELS, isHarnessId, titleFor } from "../protocol";
import { ENHANCE_INSTRUCTIONS, withAttachments, chatInstructions, inProject } from "./harness";
import { review } from "./review";

import type {
  ChatEvent,
  ChatSnapshot,
  ChatSummary,
  ClientMsg,
  ErrorCode,
  HarnessId,
  HarnessInfo,
  HostMsg,
  Item,
  Method,
  MethodParams,
  MethodResult,
  ModelRef,
  RequestResponse,
  TurnStatus,
} from "../protocol";
import type { Transcript } from "../reduce";
import type { HostEnv } from "./env";
import type { Emit, Harness, HarnessSession, McpConfig, TurnOutcome } from "./harness";
import type { ChatMeta, ChatStore } from "./store";

export class HostError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "HostError";
    this.code = code;
  }
}

export type Connection = { send(message: HostMsg): void };

export type AgentHostOptions = {
  store: ChatStore;
  harnesses: Harness[];
  /** Resolves once the environment is hydrated; probes wait for it. */
  env: Promise<HostEnv>;
  mcp: McpConfig | null;
  instructions?: string;
  version: string;
  /** How long a session outlives its last turn. */
  idleMs?: number;
  /** How old a probe may be before `refresh` re-runs it. */
  probeMaxAgeMs?: number;
  /** Where uploaded attachments are written; default a folder in the system temp dir. */
  uploadDir?: string;
  log?: (message: string) => void;
};

type Chat = {
  meta: ChatMeta;
  transcript: Transcript;
  /** Whether `transcript` has been folded from disk yet. */
  loaded: boolean;
  seq: number;
  session: HarnessSession | null;
  /** What the session was opened with; a change reopens it. */
  autoCompact: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  turn: { id: string; done: Promise<void>; abort: AbortController } | null;
  /** Items started in this turn and not yet completed, with their latest text. */
  open: Map<string, Item>;
  subscribers: Set<Connection>;
  /** Whether the "editor tools unavailable" notice has been posted. */
  noticedNoMcp: boolean;
};

const IDLE_MS = 10 * 60 * 1000;
const PROBE_MAX_AGE_MS = 60 * 1000;
/** Under the client's 60 s request timeout, so the user sees this error rather than that one. */
const ENHANCE_TIMEOUT_MS = 50 * 1000;

export class AgentHost {
  private readonly options: AgentHostOptions;
  private readonly chats = new Map<string, Chat>();
  private readonly deleting = new Map<string, Promise<void>>();
  private readonly clearing = new Map<string, Promise<{ removed: string[]; failed: number }>>();
  private readonly connections = new Set<Connection>();
  private readonly harnessById = new Map<HarnessId, Harness>();
  private disabled = new Set<HarnessId>();
  private readonly probes = new Map<HarnessId, { info: HarnessInfo; at: number }>();
  private probing: Promise<HarnessInfo[]> | null = null;
  private probeAbort: AbortController | null = null;
  private stopping = false;
  /** Prompt rewrites in flight, so `stop` can end their processes. */
  private readonly enhancing = new Map<AbortController, Promise<unknown>>();
  private readonly reviews = new Map<string, AbortController>();

  constructor(options: AgentHostOptions) {
    this.options = options;
    for (const harness of options.harnesses) this.harnessById.set(harness.id, harness);
  }

  private log(message: string): void {
    this.options.log?.(message);
  }

  // ---------------------------------------------------------------------
  // Lifecycle

  /** Loads the chat metas and settles anything a crash left running. */
  async start(): Promise<void> {
    this.disabled = await this.options.store.disabledAgents();
    for (const meta of await this.options.store.list()) {
      const chat = this.register(meta);
      if (meta.status !== "idle") {
        // The harness process is gone with the last host; the turn is over.
        await this.options.store.append(meta.id, { type: "turn.completed", turnId: "recovered", status: "interrupted" });
        chat.meta = { ...meta, status: "idle" };
        await this.options.store.writeMeta(chat.meta);
      }
    }
    void this.probeAll();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.probeAbort?.abort();
    for (const abort of this.enhancing.keys()) abort.abort(new HostError("internal", "The agent host is stopping"));
    for (const abort of this.reviews.values()) abort.abort(new HostError("internal", "The agent host is stopping"));
    await Promise.allSettled(this.enhancing.values());
    const chats = [...this.chats.values()];
    await Promise.all(
      chats.map(async (chat) => {
        if (chat.idleTimer) clearTimeout(chat.idleTimer);
        if (chat.turn) {
          chat.turn.abort.abort();
          chat.session?.respond(chat.transcript.pending?.id ?? "", "cancel");
          await chat.session?.interrupt().catch(() => {});
          await chat.turn.done.catch(() => {});
        }
        await chat.session?.close().catch(() => {});
        chat.session = null;
      }),
    );
  }

  async visualReview(id: string, request: import("@orbital/dapi").ReviewRequest, setting?: ModelRef, progress?: (usage: import("@orbital/dapi").Usage) => void): Promise<import("@orbital/dapi").ReviewOutcome> {
    const abort = new AbortController();
    this.reviews.set(id, abort);
    try {
      return await review(this.options.harnesses, await this.options.env, request, abort.signal, setting, undefined, this.disabled, progress);
    } finally {
      this.reviews.delete(id);
    }
  }

  cancelVisualReview(id: string): void {
    this.reviews.get(id)?.abort(new HostError("internal", "Review canceled"));
  }

  // ---------------------------------------------------------------------
  // Connections

  connect(connection: Connection): { receive(raw: string): void; disconnect(): void } {
    this.connections.add(connection);
    connection.send({ t: "harnesses", harnesses: this.harnessList() });
    return {
      receive: (raw) => void this.receive(connection, raw),
      disconnect: () => {
        this.connections.delete(connection);
        for (const chat of this.chats.values()) chat.subscribers.delete(connection);
      },
    };
  }

  private async receive(connection: Connection, raw: string): Promise<void> {
    let message: ClientMsg;
    try {
      message = JSON.parse(raw) as ClientMsg;
    } catch {
      return;
    }
    if (!message || message.t !== "req" || typeof message.id !== "string") return;
    try {
      const data = await this.handle(connection, message.method, message.params);
      connection.send({ t: "res", id: message.id, ok: true, data });
    } catch (error) {
      const failure =
        error instanceof HostError ? error : new HostError("internal", (error as Error)?.message ?? String(error));
      if (!(error instanceof HostError)) this.log(`${message.method} failed: ${failure.message}`);
      connection.send({ t: "res", id: message.id, ok: false, error: { code: failure.code, message: failure.message } });
    }
  }

  /** Dispatches one request. Public so tests can drive the host without a socket. */
  async handle<M extends Method>(connection: Connection, method: M, params: unknown): Promise<MethodResult<M>> {
    type R = MethodResult<M>;
    const p = (params ?? {}) as MethodParams<M>;
    switch (method) {
      case "harnesses.list":
        return this.listHarnesses((p as MethodParams<"harnesses.list">).refresh) as Promise<R>;
      case "harnesses.enable": {
        const { id, enabled } = p as MethodParams<"harnesses.enable">;
        if (!isHarnessId(id) || !this.harnessById.has(id) || typeof enabled !== "boolean") {
          throw new HostError("bad-request", "Invalid agent setting");
        }
        await this.options.store.setAgentEnabled(id, enabled);
        this.probes.delete(id);
        if (enabled) this.disabled.delete(id);
        else this.disabled.add(id);
        this.broadcast({ t: "harnesses", harnesses: this.harnessList() });
        if (enabled) {
          await this.probing;
          if (!this.probes.has(id)) await this.probeAll();
        }
        return undefined as R;
      }
      case "chats.list":
        return this.listChats(requireString(p, "projectId")) as R;
      case "chats.open":
        return this.openChat(connection, requireString(p, "chatId")) as Promise<R>;
      case "chats.close":
        this.get(requireString(p, "chatId")).subscribers.delete(connection);
        return undefined as R;
      case "chats.delete":
        return this.deleteChat(requireString(p, "chatId")) as Promise<R>;
      case "turn.send":
        return this.send(connection, p as MethodParams<"turn.send">) as Promise<R>;
      case "prompt.enhance": {
        const abort = new AbortController();
        const work = this.enhance(p as MethodParams<"prompt.enhance">, abort);
        this.enhancing.set(abort, work);
        return work.finally(() => this.enhancing.delete(abort)) as Promise<R>;
      }
      case "turn.interrupt":
        return this.interrupt(requireString(p, "chatId")) as Promise<R>;
      case "attachments.upload":
        return this.upload(p as MethodParams<"attachments.upload">) as Promise<R>;
      case "request.respond": {
        const { chatId, requestId, response } = p as MethodParams<"request.respond">;
        return this.respond(requireString({ chatId }, "chatId"), requireString({ requestId }, "requestId"), response) as R;
      }
      default:
        throw new HostError("bad-request", `Unknown method ${String(method)}`);
    }
  }

  // ---------------------------------------------------------------------
  // Attachments

  /**
   * A folder of its own per upload keeps the file's name — `image.png` for a
   * screenshot — without two uploads landing on the same path.
   */
  private async upload(params: MethodParams<"attachments.upload">): Promise<{ path: string }> {
    const name = basename(requireString(params, "name")).replace(/^\.+/, "") || "pasted";
    const data = requireString(params, "data");
    const dir = join(this.options.uploadDir ?? join(tmpdir(), "diffusion-studio-pasted"), randomUUID());
    await mkdir(dir, { recursive: true });
    const path = join(dir, name);
    await writeFile(path, Buffer.from(data, "base64"));
    return { path };
  }

  // ---------------------------------------------------------------------
  // Harnesses

  private harnessList(): HarnessInfo[] {
    return HARNESS_IDS.filter((id) => this.harnessById.has(id)).map(
      (id) => this.probes.get(id)?.info ?? { id, label: HARNESS_LABELS[id], status: this.disabled.has(id) ? "disabled" : "checking", models: [] },
    );
  }

  private async listHarnesses(refresh?: boolean | "force"): Promise<HarnessInfo[]> {
    const oldest = Math.min(...[...this.probes.values()].map((entry) => entry.at), Infinity);
    const stale = this.probes.size + this.disabled.size < this.harnessById.size || Date.now() - oldest > (this.options.probeMaxAgeMs ?? PROBE_MAX_AGE_MS);
    if (refresh === "force" || (refresh === true && stale)) return this.probeAll();
    if (this.probing) return this.probing;
    return this.harnessList();
  }

  private probeAll(): Promise<HarnessInfo[]> {
    if (this.probing) return this.probing;
    const abort = new AbortController();
    this.probeAbort = abort;
    this.probing = (async () => {
      const env = await this.options.env;
      await Promise.all(
        [...this.harnessById.values()].map(async (harness) => {
          if (this.disabled.has(harness.id)) return;
          let info: HarnessInfo;
          try {
            info = await harness.probe(env, abort.signal);
          } catch (error) {
            info = {
              id: harness.id,
              label: HARNESS_LABELS[harness.id],
              status: "error",
              detail: (error as Error)?.message ?? String(error),
              models: [],
            };
          }
          if (!this.disabled.has(harness.id)) this.probes.set(harness.id, { info, at: Date.now() });
        }),
      );
      const list = this.harnessList();
      this.broadcast({ t: "harnesses", harnesses: list });
      return list;
    })().finally(() => {
      this.probing = null;
      if (this.probeAbort === abort) this.probeAbort = null;
    });
    return this.probing;
  }

  // ---------------------------------------------------------------------
  // Chats

  private register(meta: ChatMeta): Chat {
    const chat: Chat = {
      meta,
      transcript: emptyTranscript(),
      loaded: false,
      seq: 0,
      session: null,
      autoCompact: false,
      idleTimer: null,
      turn: null,
      open: new Map(),
      subscribers: new Set(),
      noticedNoMcp: false,
    };
    this.chats.set(meta.id, chat);
    return chat;
  }

  private get(chatId: string): Chat {
    const chat = this.chats.get(chatId);
    if (!chat) throw new HostError("not-found", `No chat ${chatId}`);
    return chat;
  }

  private summary(chat: Chat): ChatSummary {
    const { cwd: _cwd, resume: _resume, ...summary } = chat.meta;
    return summary;
  }

  private listChats(projectId: string): ChatSummary[] {
    return [...this.chats.values()]
      .filter((chat) => chat.meta.projectId === projectId)
      .sort((a, b) => b.meta.updatedAt - a.meta.updatedAt)
      .map((chat) => this.summary(chat));
  }

  private async ensureLoaded(chat: Chat): Promise<void> {
    if (chat.loaded) return;
    const transcript = await this.options.store.readTranscript(chat.meta.id);
    // A turn that started while the file was read has already put items in memory.
    if (chat.loaded) return;
    chat.transcript = { ...transcript, items: [...transcript.items, ...chat.transcript.items], pending: chat.transcript.pending, turnId: chat.transcript.turnId };
    chat.loaded = true;
  }

  private checkProject(projectId: string): void {
    if (this.clearing.has(projectId)) throw new HostError("busy", "Chat history is being cleared");
  }

  private checkChat(chat: Chat): void {
    if (this.chats.get(chat.meta.id) !== chat) throw new HostError("not-found", "The chat was deleted");
    this.checkProject(chat.meta.projectId);
    if (this.deleting.has(chat.meta.id)) throw new HostError("busy", "The chat is being deleted");
  }

  private async openChat(connection: Connection, chatId: string): Promise<ChatSnapshot> {
    const chat = this.get(chatId);
    this.checkChat(chat);
    await this.ensureLoaded(chat);
    this.checkChat(chat);
    chat.subscribers.add(connection);
    return { chat: this.summary(chat), items: chat.transcript.items, seq: chat.seq, pending: chat.transcript.pending, usage: chat.transcript.usage };
  }

  private async deleteChat(chatId: string, clearing = false): Promise<void> {
    const chat = this.get(chatId);
    if (!clearing) this.checkProject(chat.meta.projectId);
    const pending = this.deleting.get(chatId);
    if (pending) return pending;
    const removal = Promise.resolve().then(async () => {
      if (chat.turn) await this.interrupt(chatId);
      if (chat.idleTimer) clearTimeout(chat.idleTimer);
      try {
        await chat.session?.close();
      } catch (error) {
        this.log(`chat session close failed: ${(error as Error)?.message ?? String(error)}`);
      }
      chat.session = null;
      chat.open.clear();
      chat.subscribers.clear();
      await this.options.store.remove(chatId);
      this.chats.delete(chatId);
    }).finally(() => this.deleting.delete(chatId));
    this.deleting.set(chatId, removal);
    return removal;
  }

  async clearChatHistory(projectId: string, verifyDisk = true): Promise<{ removed: string[]; failed: number }> {
    const pending = this.clearing.get(projectId);
    if (pending) return pending;
    const clear = Promise.resolve().then(async () => {
      const disk = new Map((verifyDisk ? await this.options.store.list(true) : []).map((meta) => [meta.id, meta]));
      const ids = [...new Set([
        ...[...disk.values()].filter((meta) => meta.projectId === projectId).map((meta) => meta.id),
        ...[...this.chats.values()].filter((chat) => chat.meta.projectId === projectId).map((chat) => chat.meta.id),
      ])];
      const results = await Promise.allSettled(ids.map(async (id) => {
        const persisted = disk.get(id);
        const live = this.chats.get(id);
        if (live && persisted && live.meta.projectId !== persisted.projectId) {
          throw new Error("Conflicting chat project identities");
        }
        if (live) await this.deleteChat(id, true);
        else await this.options.store.remove(id);
      }));
      const removed = ids.filter((_, index) => results[index].status === "fulfilled");
      return { removed, failed: ids.length - removed.length };
    }).finally(() => this.clearing.delete(projectId));
    this.clearing.set(projectId, clear);
    return clear;
  }

  /** Best-effort cleanup after the Electron project has already been trashed. */
  async deleteChats(projectId: string): Promise<void> {
    const { failed } = await this.clearChatHistory(projectId, false);
    if (failed) this.log(`Could not delete ${failed} project chats`);
  }

  // ---------------------------------------------------------------------
  // Turns

  private async send(connection: Connection, params: MethodParams<"turn.send"> & { documentGeneration?: unknown }): Promise<{ chatId: string }> {
    const text = typeof params.text === "string" ? params.text : "";
    const projectId = requireString(params, "projectId");
    this.checkProject(projectId);
    const cwd = requireString(params, "cwd");
    const model = validateModel(params.model);
    const { documentGeneration } = params;
    if (documentGeneration !== undefined && (typeof documentGeneration !== "string" ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(documentGeneration))) {
      throw new HostError("bad-request", "Invalid project document generation");
    }
    const attachments = Array.isArray(params.attachments) ? params.attachments.filter((a): a is string => typeof a === "string") : [];
    if (!text.trim() && attachments.length === 0) throw new HostError("bad-request", "Nothing to send");

    let chat: Chat;
    if (params.chatId) {
      chat = this.get(params.chatId);
      if (chat.meta.projectId !== projectId) throw new HostError("not-found", "No chat in this project");
      this.checkChat(chat);
      if (chat.meta.harness !== model.harness) throw new HostError("harness-mismatch", "A chat keeps the harness it started with");
      if (chat.turn) throw new HostError("busy", "A turn is already running");
      await this.ensureLoaded(chat);
    } else if (!this.harnessById.has(model.harness)) {
      throw new HostError("harness-unavailable", `${HARNESS_LABELS[model.harness]} is not available`);
    } else {
      const now = Date.now();
      chat = this.register({
        id: randomUUID(),
        projectId,
        title: titleFor(text || attachments.map(baseName).join(", ")),
        harness: model.harness,
        model: model.model,
        ...(model.effort ? { effort: model.effort } : {}),
        status: "idle",
        createdAt: now,
        updatedAt: now,
        cwd,
        resume: null,
      });
      chat.loaded = true;
      chat.subscribers.add(connection);
    }

    if (!this.probes.has(model.harness) && !this.disabled.has(model.harness)) await this.probeAll();
    this.checkChat(chat);
    const probe = this.probes.get(model.harness)?.info;
    if (!probe || probe.status !== "ready") {
      if (!params.chatId) this.chats.delete(chat.meta.id);
      throw new HostError("harness-unavailable", probe?.detail ?? `${HARNESS_LABELS[model.harness]} is ${probe?.status.replace("-", " ") ?? "unavailable"}`);
    }
    const advertised = probe.models.find((entry) => entry.id === model.model);
    if (model.effort && (!advertised?.efforts || !advertised.efforts.includes(model.effort))) {
      if (!params.chatId) this.chats.delete(chat.meta.id);
      throw new HostError("bad-request", `Reasoning effort "${model.effort}" is not supported by ${model.model}`);
    }

    if (chat.turn) throw new HostError("busy", "A turn is already running");
    if (chat.idleTimer) clearTimeout(chat.idleTimer);
    chat.idleTimer = null;

    this.checkChat(chat);
    const previous = chat.meta;
    const autoCompact = params.autoCompact === true;
    const closeSession = previous.cwd !== cwd || chat.autoCompact !== autoCompact;
    const turnId = randomUUID();
    const user: Item = { id: `u-${turnId.slice(0, 12)}`, kind: "user", text, ...(attachments.length ? { attachments } : {}) };
    const emit = this.emitter(chat, turnId);
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => (resolveDone = resolve));
    const abort = new AbortController();
    chat.turn = { id: turnId, done, abort };
    chat.meta = { ...previous, cwd, model: model.model, ...(model.effort ? { effort: model.effort } : { effort: undefined }), status: "running", updatedAt: Date.now() };
    try {
      await this.options.store.writeMeta(chat.meta);
      this.checkChat(chat);
      if (abort.signal.aborted) throw new HostError("busy", "The turn was interrupted before it started");
    } catch (error) {
      chat.meta = previous;
      chat.turn = null;
      resolveDone();
      this.scheduleIdle(chat);
      throw error;
    }
    emit({ type: "chat.updated", chat: this.summary(chat) });
    emit({ type: "turn.started", turnId, model: model.model, user });

    chat.autoCompact = autoCompact;
    void this.runTurn(chat, turnId, withAttachments(text, attachments), model.model, model.effort, emit, abort.signal, closeSession, documentGeneration)
      .catch((error: Error) => this.log(`turn finalization failed: ${error.message}`)).finally(resolveDone);
    return { chatId: chat.meta.id };
  }

  /** One throwaway session in an empty folder, without the editor's tools: the project is never in reach. */
  private async enhance(params: MethodParams<"prompt.enhance">, abort: AbortController): Promise<{ text: string }> {
    const draft = requireString(params, "text").trim();
    if (!draft) throw new HostError("bad-request", "Nothing to enhance");
    const { harness: id, model } = validateModel(params.model);
    const context = typeof params.context === "string" ? params.context.trim() : "";
    if (!this.probes.has(id) && !this.disabled.has(id)) await this.probeAll();
    const probe = this.probes.get(id)?.info;
    const harness = this.harnessById.get(id);
    if (!harness || probe?.status !== "ready") throw new HostError("harness-unavailable", probe?.detail ?? `${HARNESS_LABELS[id]} is not available`);
    const advertised = probe.models.find((entry) => entry.id === model);
    const effort = advertised?.efforts?.includes("low") ? "low" : undefined;

    const { signal } = abort;
    const replies = new Map<string, string>();
    const emit: Emit = (event) => {
      if (event.type === "request.opened" || ("item" in event && event.item.kind === "tool")) {
        abort.abort(new HostError("internal", "The model tried to act on the prompt instead of rewriting it"));
      } else if (event.type === "item.delta") {
        const text = replies.get(event.itemId);
        if (text !== undefined) replies.set(event.itemId, text + event.text);
      } else if ("item" in event && event.item.kind === "assistant") {
        replies.set(event.item.id, event.item.text);
      }
    };
    let session: HarnessSession | null = null;
    signal.addEventListener("abort", () => void session?.interrupt().catch(() => {}), { once: true });
    const timer = setTimeout(() => abort.abort(new HostError("internal", "The model took too long to answer")), ENHANCE_TIMEOUT_MS);
    const cwd = await mkdtemp(join(tmpdir(), "orbital-prompt-"));
    try {
      const env = await this.options.env;
      signal.throwIfAborted();
      session = await harness.open({ cwd, model, effort, mcp: null, textOnly: true, instructions: ENHANCE_INSTRUCTIONS, env, signal, emit });
      signal.throwIfAborted();
      const message = `${context ? `<context>\n${context}\n</context>\n\n` : ""}<draft>\n${draft}\n</draft>`;
      const outcome = await session.send(message, { model, effort, defaultEffort: advertised?.defaultEffort }, emit, signal);
      signal.throwIfAborted();
      if (outcome.status !== "completed") throw new Error(outcome.error ?? "The model stopped before answering");
      // Some agents narrate first; the last message is the answer.
      const text = [...replies.values()].map((reply) => reply.trim()).filter(Boolean).at(-1);
      if (!text) throw new Error("The model returned an empty prompt");
      return { text };
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    } finally {
      clearTimeout(timer);
      await session?.close().catch(() => {});
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
  }

  private emitter(chat: Chat, turnId: string): Emit {
    return (event) => {
      if (chat.turn?.id !== turnId) return;
      if (event.type === "turn.completed") event = { ...event, turnId };
      if (event.type === "item.delta") {
        const itemId = event.itemId;
        const item = chat.transcript.items.find((entry) => entry.id === itemId);
        const room = item && (item.kind === "assistant" || item.kind === "reasoning")
          ? ITEM_TEXT_MAX - item.text.length
          : 0;
        if (room <= 0) return;
        event = { ...event, text: event.text.slice(0, room) };
        if (!event.text) return;
      } else if (event.type === "item.started" || event.type === "item.completed" || event.type === "turn.started") {
        event = event.type === "turn.started"
          ? { ...event, user: truncateItemText(event.user) }
          : { ...event, item: truncateItemImages(chat.transcript.items, truncateItemText(event.item)) };
      }
      chat.transcript = reduce(chat.transcript, event);
      // Track what is still open, so an ended turn can close it out.
      if (event.type === "item.started") chat.open.set(event.item.id, event.item);
      else if (event.type === "item.completed") chat.open.delete(event.item.id);
      else if (event.type === "item.delta" && chat.open.has(event.itemId)) {
        const current = chat.transcript.items.find((item) => item.id === event.itemId);
        if (current) chat.open.set(event.itemId, current);
      }
      if (event.type === "request.opened" && chat.meta.status === "running") {
        chat.meta = { ...chat.meta, status: "waiting", updatedAt: Date.now() };
        void this.options.store.writeMeta(chat.meta);
        this.publish(chat, { type: "chat.updated", chat: this.summary(chat) });
      } else if (event.type === "request.resolved" && chat.meta.status === "waiting" && chat.turn) {
        chat.meta = { ...chat.meta, status: "running", updatedAt: Date.now() };
        void this.options.store.writeMeta(chat.meta);
        this.publish(chat, { type: "chat.updated", chat: this.summary(chat) });
      }
      this.publish(chat, event);
    };
  }

  private publish(chat: Chat, event: ChatEvent): void {
    chat.seq += 1;
    if (isPersistedEvent(event)) {
      this.options.store.append(chat.meta.id, event).catch((error: Error) => this.log(`append failed: ${error.message}`));
    }
    const message: HostMsg = { t: "event", chatId: chat.meta.id, seq: chat.seq, event };
    for (const subscriber of chat.subscribers) subscriber.send(message);
  }

  private async runTurn(chat: Chat, turnId: string, text: string, model: string, effort: string | undefined, emit: Emit,
    signal: AbortSignal, closeSession: boolean, documentGeneration?: string): Promise<void> {
    let outcome: TurnOutcome;
    try {
      if (!this.options.mcp && !chat.noticedNoMcp) {
        chat.noticedNoMcp = true;
        emit({ type: "item.completed", item: { id: `n-${turnId.slice(0, 12)}`, kind: "notice", level: "info", text: "Editor tools unavailable" } });
      }
      const session = await this.ensureSession(chat, model, effort, emit, signal, closeSession, documentGeneration);
      const defaultEffort = this.probes.get(chat.meta.harness)?.info.models.find((entry) => entry.id === model)?.defaultEffort;
      outcome = signal.aborted
        ? { status: "interrupted" }
        : (await session.send(text, { model, effort, defaultEffort }, emit, signal)) ?? { status: "completed" };
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      outcome = signal.aborted ? { status: "interrupted" } : { status: "failed", error: message };
      if (!signal.aborted) {
        emit({ type: "item.completed", item: { id: `n-${turnId.slice(0, 12)}-err`, kind: "notice", level: "error", text: message } });
      }
    }
    if (signal.aborted && outcome.status === "completed") outcome = { status: "interrupted" };
    this.finalizeOpen(chat, outcome.status, emit);
    emit({ type: "turn.completed", turnId, status: outcome.status, ...(outcome.error ? { error: outcome.error } : {}) });
    chat.meta = { ...chat.meta, status: "idle", resume: chat.session?.resume ?? chat.meta.resume, updatedAt: Date.now() };
    try {
      await this.options.store.writeMeta(chat.meta);
      emit({ type: "chat.updated", chat: this.summary(chat) });
    } finally {
      chat.turn = null;
      this.scheduleIdle(chat);
    }
  }

  /** Whatever the harness left open is closed out so the log holds what was seen. */
  private finalizeOpen(chat: Chat, status: TurnStatus, emit: Emit): void {
    for (const item of [...chat.open.values()]) {
      const latest = chat.transcript.items.find((entry) => entry.id === item.id) ?? item;
      if (latest.kind === "tool") {
        emit({ type: "item.completed", item: { ...latest, status: status === "completed" ? "done" : "failed" } });
      } else if (latest.kind === "assistant" || latest.kind === "reasoning") {
        if (latest.text) emit({ type: "item.completed", item: latest });
        else chat.open.delete(item.id);
      } else {
        emit({ type: "item.completed", item: latest });
      }
    }
    chat.open.clear();
  }

  private async ensureSession(chat: Chat, model: string, effort: string | undefined, emit: Emit,
    signal: AbortSignal, closeSession: boolean, documentGeneration?: string): Promise<HarnessSession> {
    const existing = chat.session;
    if (existing) {
      if (!closeSession && (!existing.isCurrent || await existing.isCurrent(signal, documentGeneration))) return existing;
      chat.session = null;
      // Scoped children must be retired before any replacement can open.
      if (existing.isCurrent) await existing.close();
      else await existing.close().catch(() => {});
    }
    signal.throwIfAborted();
    const harness = this.harnessById.get(chat.meta.harness);
    if (!harness) throw new HostError("harness-unavailable", `${HARNESS_LABELS[chat.meta.harness]} is not available`);
    const env = await this.options.env;
    const session = await harness.open({
      cwd: chat.meta.cwd,
      model,
      effort,
      resume: chat.meta.resume ?? undefined,
      mcp: this.options.mcp && inProject(this.options.mcp, chat.meta.cwd),
      instructions: chatInstructions(chat.meta.cwd, this.options.instructions),
      env,
      signal,
      documentGeneration,
      autoCompact: chat.autoCompact,
      emit,
    });
    chat.session = session;
    chat.meta = { ...chat.meta, resume: session.resume };
    return session;
  }

  private scheduleIdle(chat: Chat): void {
    if (chat.idleTimer) clearTimeout(chat.idleTimer);
    if (this.stopping) return;
    chat.idleTimer = setTimeout(() => {
      chat.idleTimer = null;
      if (chat.turn) return;
      const session = chat.session;
      chat.session = null;
      void session?.close().catch(() => {});
    }, this.options.idleMs ?? IDLE_MS);
  }

  private async interrupt(chatId: string): Promise<void> {
    const chat = this.get(chatId);
    const turn = chat.turn;
    if (!turn) return;
    turn.abort.abort();
    const pending = chat.transcript.pending;
    if (pending) chat.session?.respond(pending.id, "cancel");
    await chat.session?.interrupt().catch(() => {});
    await turn.done;
  }

  private respond(chatId: string, requestId: string, response: RequestResponse): void {
    const chat = this.get(chatId);
    const pending = chat.transcript.pending;
    if (!pending || pending.id !== requestId || !chat.session) throw new HostError("no-request", "No question is waiting");
    if (response !== "skip" && response !== "cancel" && (typeof response !== "object" || typeof response.answers !== "object")) {
      throw new HostError("bad-request", "Malformed response");
    }
    chat.session.respond(requestId, response);
  }

  private broadcast(message: HostMsg): void {
    for (const connection of this.connections) connection.send(message);
  }
}

function requireString(record: object, key: string): string {
  const value = (record as Record<string, unknown>)[key];
  if (typeof value !== "string" || !value) throw new HostError("bad-request", `Missing ${key}`);
  return value;
}

function validateModel(value: unknown): ModelRef {
  const model = value as Partial<ModelRef> | undefined;
  if (!model || !isHarnessId(model.harness) || typeof model.model !== "string") {
    throw new HostError("bad-request", "Missing model");
  }
  return { harness: model.harness, model: model.model, ...(typeof model.effort === "string" ? { effort: model.effort } : {}) };
}

function baseName(path: string): string {
  return path.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || path;
}
