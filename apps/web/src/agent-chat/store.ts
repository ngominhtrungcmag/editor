/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The chat state the UI renders, at module level so it outlives any page:
// a Solid store fed by the host's snapshots and events through the shared
// reducer. Deltas are batched per animation frame. Everything the host
// owns (chats, transcripts, questions) is a view here; what is ours alone
// is the draft per chat, which tab is up, and which chat each project shows.

import { batch, createRoot } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { toast } from "somoto";

import {
  AgentChatError,
  emptyTranscript,
  reduce,
  type ChatEvent,
  type ChatSnapshot,
  type ChatSummary,
  type HarnessInfo,
  type Item,
  type ModelRef,
  type RequestResponse,
  type ConnectionState,
} from "@orbital/agent-chat";
import type { Transcript } from "@orbital/agent-chat";

import { store as settings } from "@/init";
import { editorSession } from "@/dapi/session";
import { track } from "@/lib/analytics";
import { createStoredSignal } from "@/lib/store";
import { isLegacyDesktop } from "@/lib/desktop";
import { filmHarness } from "@/lib/film-harness";
import { projectRoute } from "@/hooks/use-project-route";
import type { ProjectInfo } from "@/projects";

import { attachmentFromPath, releaseAttachmentPreviews, type Attachment } from "./attachments";
import { client, hasHost } from "./connection";
import { setVideoSkillFor } from "./video-skill-state";
import { videoSkillPrompt, type VideoSkillSelection } from "./video-skills";
import { atEffort, rememberEffort, withRememberedEffort, type EffortMemory } from "./effort";

export type SidebarTab = "assets" | "chat" | "blender" | "film";

export type Draft = { text: string; attachments: Attachment[] };

/** The draft key for a chat that does not exist yet. */
export const draftKey = (projectId: string, chatId: string | null): string => chatId ?? `new:${projectId}`;

type State = {
  connection: ConnectionState;
  harnesses: HarnessInfo[];
  /** Transcripts by chat id, for every chat opened this session. */
  chats: Record<string, Transcript>;
  /** History by project id, newest first. */
  lists: Record<string, ChatSummary[]>;
  drafts: Record<string, Draft>;
  /** The user item shown while `turn.send` is in flight, by draft key. */
  sending: Record<string, Item | null>;
};

const EMPTY_DRAFT: Draft = { text: "", attachments: [] };
const PROBE_MAX_AGE_MS = 60_000;
const CONNECT_TIMEOUT_MS = 4000;

/** Whether agents compact a long chat by themselves. Off until the user turns it on; takes effect with the next message. */
export const [autoCompact, setAutoCompact] = createStoredSignal(settings.define<boolean>("agentChat.autoCompact", false));

const [state, setState] = createStore<State>({
  connection: "closed",
  harnesses: [],
  chats: {},
  lists: {},
  drafts: {},
  sending: {},
});

export { state as chatState };

// --- settings that persist ---------------------------------------------

const root = createRoot(() => {
  const [tab, setTab] = createStoredSignal(settings.define<SidebarTab>("leftSidebar.tab", "assets"));
  const [model, setModel] = createStoredSignal(settings.define<ModelRef | null>("agentChat.model", null));
  const [active, setActive] = createStoredSignal(settings.define<Record<string, string>>("agentChat.active", {}));
  const [efforts, setEfforts] = createStoredSignal(settings.define<EffortMemory>("agentChat.efforts", {}));
  return { tab, setTab, model, setModel, active, setActive, efforts, setEfforts };
});

/** Fall back without replacing the saved Film tab, so turning the harness back on restores it. */
export function sidebarTab(): SidebarTab {
  const tab = root.tab();
  return tab === "film" && !filmHarness() ? "assets" : tab;
}
export const setSidebarTab = root.setTab;

/** The remembered model, whether or not its harness is currently ready. */
export const storedModel = root.model;

/** Picks a model; the effort last chosen for it comes along. */
export function setStoredModel(ref: ModelRef): void {
  root.setModel(withRememberedEffort(ref, root.efforts(), state.harnesses));
}

/** Picks an effort for a model and remembers it for that model; undefined is Default. */
export function setStoredEffort(ref: ModelRef, effort: string | undefined): void {
  const next = atEffort(ref, effort);
  root.setEfforts(rememberEffort(root.efforts(), next));
  root.setModel(next);
}

/** Sentinel for "the empty draft chat" in the per-project active map. */
const DRAFT = "";

/** The chat a project's panel shows: the remembered one, else the newest, else a draft (null). */
export function activeChatId(projectId: string): string | null {
  const remembered = root.active()[projectId];
  if (remembered === DRAFT) return null;
  if (remembered && (state.chats[remembered] || state.lists[projectId]?.some((chat) => chat.id === remembered))) return remembered;
  return state.lists[projectId]?.[0]?.id ?? null;
}

export function setActiveChat(projectId: string, chatId: string | null): void {
  root.setActive({ ...root.active(), [projectId]: chatId ?? DRAFT });
}

// --- connection ---------------------------------------------------------

let connected = false;
let harnessesAt = 0;

/** Connects once; safe to call from anywhere the chat is about to be used. */
export function ensureConnected(): void {
  if (connected) return;
  connected = true;
  client.onState((connection) => setState("connection", connection));
  client.onHarnesses((harnesses) => {
    harnessesAt = Date.now();
    setState("harnesses", harnesses);
  });
  setState("connection", hasHost() ? "connecting" : "unavailable");
  if (hasHost()) client.connect();
}

/** Resolves once the socket is open, or rejects after a short wait. */
function whenOpen(): Promise<void> {
  ensureConnected();
  if (client.state === "open") return Promise.resolve();
  if (!hasHost()) return Promise.reject(new AgentChatError("disconnected", "Chat runs in the desktop app"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new AgentChatError("disconnected", "The agent host is not running"));
    }, CONNECT_TIMEOUT_MS);
    const stop = client.onState((connection) => {
      if (connection !== "open") return;
      clearTimeout(timer);
      stop();
      resolve();
    });
  });
}

/** Re-runs the probes when the cached ones are older than a minute. */
export function refreshHarnesses(): void {
  if (client.state !== "open" || Date.now() - harnessesAt < PROBE_MAX_AGE_MS) return;
  harnessesAt = Date.now();
  void client.request("harnesses.list", { refresh: true }).catch(() => {});
}

export const readyHarnesses = (): HarnessInfo[] => state.harnesses.filter((harness) => harness.status === "ready");

/** Families picked before anything is remembered, best first, across every ready harness. */
const PREFERRED_MODELS = [/astra/i, /sol/i, /fable/i, /opus/i];

/**
 * The model the composers send with: the remembered one if its harness is
 * ready, else the best preferred family on offer, else the first ready default.
 */
export function currentModel(): ModelRef | null {
  const ready = readyHarnesses();
  const remembered = root.model();
  if (remembered) {
    const harness = ready.find((entry) => entry.id === remembered.harness);
    if (harness && harness.models.some((model) => model.id === remembered.model)) return withRememberedEffort(remembered, root.efforts(), ready);
  }
  for (const pattern of PREFERRED_MODELS) {
    for (const harness of ready) {
      const match = harness.models.find((model) => pattern.test(model.id) || pattern.test(model.label));
      if (match) return { harness: harness.id, model: match.id };
    }
  }
  const first = ready[0];
  if (!first) return null;
  const model = first.defaultModel ?? first.models[0]?.id;
  return model ? { harness: first.id, model } : null;
}

/** The label the pickers show for a model ref. */
export function modelLabel(ref: ModelRef | null): string {
  if (!ref) return "No agent available";
  const harness = state.harnesses.find((entry) => entry.id === ref.harness);
  return harness?.models.find((model) => model.id === ref.model)?.label ?? ref.model;
}

// --- events -------------------------------------------------------------

const queue = new Map<string, ChatEvent[]>();
let flushScheduled = false;
/** New chats whose optimistic item waits for the first snapshot, by chat id → draft key. */
const awaitingSnapshot = new Map<string, string>();

function flush(): void {
  flushScheduled = false;
  if (queue.size === 0) return;
  const pending = [...queue];
  queue.clear();
  batch(() => {
    for (const [chatId, events] of pending) {
      let transcript = state.chats[chatId] ?? emptyTranscript();
      for (const event of events) {
        transcript = reduce(transcript, event);
        if (event.type === "chat.updated") upsertSummary(event.chat);
        if (event.type === "turn.started") setState("sending", chatId, null);
      }
      setState("chats", chatId, transcript);
    }
  });
}

function scheduleFlush(): void {
  if (flushScheduled) return;
  flushScheduled = true;
  requestAnimationFrame(flush);
  // A hidden tab gets no frames; the timer keeps history and status honest.
  setTimeout(flush, 120);
}

function upsertSummary(chat: ChatSummary): void {
  setState(
    "lists",
    chat.projectId,
    produce((list) => {
      if (!list) return;
      const index = list.findIndex((entry) => entry.id === chat.id);
      if (index >= 0) list[index] = chat;
      else list.unshift(chat);
      list.sort((a, b) => b.updatedAt - a.updatedAt);
    }),
  );
  if (!state.lists[chat.projectId]) setState("lists", chat.projectId, [chat]);
}

const subscriptions = new Map<string, () => void>();
const historyRefreshes = new Map<string, object>();

/** Subscribes to a chat (once); the transcript lands in the store and stays current. */
export function openChat(chatId: string): void {
  ensureConnected();
  if (subscriptions.has(chatId)) return;
  const unsubscribe = client.open(chatId, (message) => {
    if (message.type === "snapshot") {
      applySnapshot(message.snapshot);
      const key = awaitingSnapshot.get(chatId);
      if (key) {
        awaitingSnapshot.delete(chatId);
        setState("sending", key, null);
      }
      return;
    }
    const events = queue.get(chatId);
    if (events) events.push(message.event);
    else queue.set(chatId, [message.event]);
    scheduleFlush();
  });
  subscriptions.set(chatId, unsubscribe);
}

function applySnapshot(snapshot: ChatSnapshot): void {
  queue.delete(snapshot.chat.id);
  batch(() => {
    setState("chats", snapshot.chat.id, { items: snapshot.items, pending: snapshot.pending, turnId: null, chat: snapshot.chat, usage: snapshot.usage });
    upsertSummary(snapshot.chat);
  });
}

/** Fetches a project's history; the store keeps it current from then on. */
export async function refreshChats(projectId: string): Promise<void> {
  const refresh = {};
  historyRefreshes.set(projectId, refresh);
  try {
    await whenOpen();
    const list = await client.request("chats.list", { projectId });
    if (historyRefreshes.get(projectId) === refresh) setState("lists", projectId, list);
  } catch {
    // Offline: whatever the store holds stays.
  } finally {
    if (historyRefreshes.get(projectId) === refresh) historyRefreshes.delete(projectId);
  }
}

// --- drafts -------------------------------------------------------------

export const draft = (key: string): Draft => state.drafts[key] ?? EMPTY_DRAFT;

export function setDraftText(key: string, text: string): void {
  setState("drafts", key, { ...draft(key), text });
}

export function setDraftAttachments(key: string, attachments: Attachment[]): void {
  const previous = draft(key).attachments;
  setState("drafts", key, { ...draft(key), attachments });
  releaseUnretainedPreviews(previous);
}

export function clearDraft(key: string): void {
  const previous = draft(key).attachments;
  setState("drafts", key, EMPTY_DRAFT);
  releaseUnretainedPreviews(previous);
}

/** A preview can be carried to another draft key, so only revoke unreferenced URLs. */
function releaseUnretainedPreviews(previous: Attachment[]): void {
  if (previous.length === 0) return;
  const retained = new Set<string>();
  for (const entry of Object.values(state.drafts)) {
    for (const attachment of entry.attachments) {
      if (attachment.preview) retained.add(attachment.preview);
    }
  }
  releaseAttachmentPreviews(previous.filter((attachment) => !attachment.preview || !retained.has(attachment.preview)));
}

// --- actions ------------------------------------------------------------

export type SendOptions = {
  projectId: string;
  cwd: string;
  chatId: string | null;
  text: string;
  attachments: string[];
  model: ModelRef;
};

/** Sends a turn; resolves with the chat id as soon as the host accepted it. */
export async function send(options: SendOptions): Promise<string> {
  const scoped = isLegacyDesktop() && (options.model.harness === "antigravity" || options.model.harness === "opencode2");
  const documentGeneration = scoped ? (window as Window & { __orbitalDocument?: string }).__orbitalDocument : undefined;
  if (scoped && !documentGeneration) throw new Error("The project document is unavailable.");
  const key = draftKey(options.projectId, options.chatId);
  track("prompt_sent", {
    new_chat: !options.chatId,
    harness: options.model.harness,
    model: options.model.model,
    length: options.text.length,
    attachments: options.attachments.length,
  });
  const optimistic: Item = {
    id: `optimistic-${Date.now()}`,
    kind: "user",
    text: options.text,
    ...(options.attachments.length ? { attachments: options.attachments } : {}),
  };
  setState("sending", key, optimistic);
  try {
    await whenOpen();
    const params = {
      ...(options.chatId ? { chatId: options.chatId } : {}),
      projectId: options.projectId,
      cwd: options.cwd,
      text: options.text,
      ...(options.attachments.length ? { attachments: options.attachments } : {}),
      model: options.model,
      ...(autoCompact() ? { autoCompact: true } : {}),
      ...(documentGeneration ? { documentGeneration } : {}),
    };
    const { chatId } = await client.request("turn.send", params);
    if (!options.chatId) {
      awaitingSnapshot.set(chatId, key);
      setActiveChat(options.projectId, chatId);
    }
    openChat(chatId);
    flush();
    if (options.chatId) setState("sending", key, null);
    return chatId;
  } catch (error) {
    setState("sending", key, null);
    throw error;
  }
}

/** Rewrites a draft prompt with the given model; the caller decides what to do with the result. */
export async function enhancePrompt(params: { text: string; context?: string; model: ModelRef }): Promise<string> {
  await whenOpen();
  return (await client.request("prompt.enhance", params)).text;
}

export async function interrupt(chatId: string): Promise<void> {
  await client.request("turn.interrupt", { chatId });
}

export async function respond(chatId: string, requestId: string, response: RequestResponse): Promise<void> {
  await client.request("request.respond", { chatId, requestId, response });
}

export async function deleteChat(projectId: string, chatId: string): Promise<void> {
  subscriptions.get(chatId)?.();
  subscriptions.delete(chatId);
  await client.request("chats.delete", { chatId });
  forgetClearedChats(projectId, [chatId]);
}

export function forgetClearedChats(projectId: string, chatIds: string[]): void {
  const removed = new Set(chatIds);
  const removedDraftAttachments = [...removed].flatMap((chatId) => draft(chatId).attachments);
  historyRefreshes.delete(projectId);
  batch(() => {
    setState("lists", projectId, (list) => (list ?? []).filter((entry) => !removed.has(entry.id)));
    for (const chatId of removed) {
      subscriptions.get(chatId)?.();
      subscriptions.delete(chatId);
      queue.delete(chatId);
      const key = awaitingSnapshot.get(chatId);
      if (key) setState("sending", key, null);
      awaitingSnapshot.delete(chatId);
      setState("chats", chatId, undefined!);
      setState("drafts", chatId, undefined!);
      setState("sending", chatId, null);
    }
    const active = root.active()[projectId];
    if (active && removed.has(active)) setActiveChat(projectId, activeChatId(projectId));
  });
  releaseUnretainedPreviews(removedDraftAttachments);
}

/** The transcript to render for a chat; empty until its snapshot lands. */
export const transcriptOf = (chatId: string | null): Transcript => (chatId ? (state.chats[chatId] ?? emptyTranscript()) : emptyTranscript());

/** The summary as the host last reported it; the list's copy until the transcript's arrives. */
export function summaryOf(projectId: string, chatId: string | null): ChatSummary | null {
  if (!chatId) return null;
  return state.chats[chatId]?.chat ?? state.lists[projectId]?.find((entry) => entry.id === chatId) ?? null;
}

// --- home-view handoff ---------------------------------------------------

export type StartChatOptions = {
  project: Pick<ProjectInfo, "id" | "dir">;
  text: string;
  attachments: string[];
  model: ModelRef;
  /** The home view's video setup; the project's chat keeps it when it is on. */
  videoSkill?: VideoSkillSelection;
};

const DASHBOARD_CHAT = "agent-chat:project-handoff";

export function stageDashboardChat({ project, text, attachments, model, videoSkill }: StartChatOptions): string {
  const id = crypto.randomUUID();
  window.sessionStorage.setItem(DASHBOARD_CHAT, JSON.stringify({ id, projectId: project.id, cwd: project.dir, text, attachments, model, videoSkill }));
  return id;
}

function pendingDashboardChat(id: string) {
  const raw = window.sessionStorage.getItem(DASHBOARD_CHAT);
  if (!raw) return;
  const pending = JSON.parse(raw) as {
    id: string; projectId: string; cwd: string; text: string; attachments: string[]; model: ModelRef; videoSkill?: VideoSkillSelection;
  };
  if (pending.id !== id) return;
  window.sessionStorage.removeItem(DASHBOARD_CHAT);
  return pending;
}

export function cancelDashboardChat(id: string): void {
  pendingDashboardChat(id);
}

export function activateDashboardChat(): void {
  const editor = editorSession();
  if (!editor) return;
  const id = new URLSearchParams(window.location.hash.split("?")[1]).get("chatHandoff");
  if (!id) return;
  const project = { id: editor.project.id(), dir: editor.project.dir() };
  try {
    const pending = pendingDashboardChat(id);
    if (!pending || pending.projectId !== project.id || pending.cwd !== project.dir ||
        typeof pending.text !== "string" || !Array.isArray(pending.attachments) ||
        !pending.attachments.every((path) => typeof path === "string") ||
        (pending.model?.harness !== "antigravity" && pending.model?.harness !== "opencode2") ||
        typeof pending.model.model !== "string") return;
    // Remove before sending so a reload cannot replay an acknowledged prompt.
    void startChat({ project, text: pending.text, attachments: pending.attachments, model: pending.model, videoSkill: pending.videoSkill });
  } catch {
    toast.error("Could not restore the dashboard prompt");
  }
}

/**
 * Starts a chat from the dashboard: sends the first turn, makes the new chat
 * the project's active one and opens the Chat tab, so the editor lands with
 * the reply already streaming. On failure the text survives as the project's
 * draft and the error is a toast; home navigates either way.
 */
export async function startChat(options: StartChatOptions): Promise<void> {
  const projectId = options.project.id;
  const videoSkill = options.videoSkill && options.videoSkill.workflow !== "none" ? options.videoSkill : null;
  if (videoSkill) setVideoSkillFor(projectId, videoSkill);
  setSidebarTab("chat");
  // The layout provider is not mounted on the dashboard, so its stored key
  // is written directly: the editor reads it when it mounts.
  settings.define<boolean>("layout.uiVisible", true).value = true;
  try {
    await send({ 
      projectId, 
      cwd: options.project.dir, 
      chatId: null, 
      text: `${videoSkill ? videoSkillPrompt(videoSkill) : ""}${options.text}`,
      attachments: options.attachments, 
      model: options.model,
    });
  } catch (error) {
    setActiveChat(projectId, null);
    setState("drafts", draftKey(projectId, null), {
      text: options.text,
      attachments: options.attachments.map(attachmentFromPath),
    });
    toast.error("Could not start the chat", { description: (error as Error).message });
  }
}

/** The route a started chat lands on. */
export const chatRoute = (project: ProjectInfo): string => projectRoute(project.id || project.name);

/** Left sidebar width by tab: room for about 50 characters of 12 px text on the Chat tab. */
export const ASSETS_SIDEBAR_WIDTH = 264;
export const CHAT_SIDEBAR_WIDTH = 340;

export const leftSidebarWidth = (): number => (sidebarTab() === "assets" ? ASSETS_SIDEBAR_WIDTH : CHAT_SIDEBAR_WIDTH);

/** For the empty state: why nothing can be sent right now, or null. */
export function blockedReason(model: ModelRef | null): string | null {
  if (state.connection === "unavailable") {
    return isLegacyDesktop() ? "The local agent host is unavailable." : "Chat runs in the desktop app.";
  }
  if (state.connection !== "open") return "Connecting to the agent host…";
  if (state.harnesses.length && state.harnesses.every((harness) => harness.status === "checking")) return "Looking for Claude Code, Codex, Antigravity, OpenCode 2, Pi and local models…";
  const selected = state.harnesses.find((agent) => agent.id === model?.harness);
  if (selected && selected.status !== "ready") {
    return selected.detail ?? `${selected.label} is ${selected.status.replace("-", " ")}. Check Settings → Agents.`;
  }
  if (!readyHarnesses().length) {
    if (state.harnesses.some((agent) => agent.status === "disabled")) return "No agent is ready. Check Settings → Agents.";
    const detail = state.harnesses.map((harness) => harness.detail).find(Boolean);
    return detail ? `No agent is ready. ${detail}.` : "Install OpenCode 2, Pi, Claude Code or Codex to chat.";
  }
  return null;
}
