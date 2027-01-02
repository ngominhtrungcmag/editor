/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent inside the Blender tab: the same chats, models and composer as the
// Chat tab, with one chat per film instead of the project's active one.

import { Show, createEffect, createMemo, createSignal, mapArray } from "solid-js";
import { toast } from "somoto";

import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { useProject } from "@/context/project";
import { mainBridge } from "@/lib/ipc";

import { COMPACT_COMMAND, type Item, type ModelRef } from "@orbital/agent-chat";

import { attachmentPaths } from "./attachments";
import { agentOpen, changePrompt, check, filmChats, newShotPrompt, setAgentOpen, setFilmChats, typedPrompt } from "./blender-store";
import { Composer } from "./composer";
import { QuestionCard } from "./question-card";
import {
  blockedReason,
  chatState,
  clearDraft,
  currentModel,
  draft,
  draftKey,
  interrupt,
  openChat,
  refreshChats,
  respond,
  send,
  setDraftAttachments,
  setDraftText,
  setStoredEffort,
  setStoredModel,
  storedModel,
  summaryOf,
  transcriptOf,
} from "./store";
import { Transcript } from "./transcript";

export type BlenderAgent = ReturnType<typeof createBlenderAgent>;

type Options = {
  /** The film the agent works on, or null on the list, where a prompt starts a new one. */
  film(): { dir: string; shots: number } | null;
  /** Shows a film that was just created. */
  onCreated(dir: string): Promise<void>;
};

export function createBlenderAgent(options: Options) {
  const project = useProject();
  const [creating, setCreating] = createSignal(false);
  const [sendCount, setSendCount] = createSignal(0);
  /** The draft the last model or effort pick was made in; elsewhere a chat shows its own. */
  const [pickedIn, setPickedIn] = createSignal<string | null>(null);

  createEffect(() => void refreshChats(project.id()));
  const dir = createMemo(() => options.film()?.dir ?? null);
  const chatOf = (film: string) => summaryOf(project.id(), filmChats()[film] ?? null);
  const chat = createMemo(() => (dir() ? chatOf(dir()!) : null));
  const chatId = createMemo(() => chat()?.id ?? null);
  createEffect(() => {
    const id = chatId();
    if (id) openChat(id);
  });

  const key = createMemo(() => dir() ?? `blender:${project.id()}`);
  const transcript = createMemo(() => transcriptOf(chatId()));
  const sending = () => (dir() ? (chatState.sending[draftKey(project.id(), chatId())] ?? null) : null);
  // Cached per item, so a streaming reply does not redraw the messages above it.
  const items = mapArray(
    () => (sending() ? [...transcript().items, sending()!] : transcript().items),
    (item): Item => (item.kind === "user" ? { ...item, text: typedPrompt(item.text) } : item),
  );
  const waiting = () => transcript().pending !== null;
  const running = () => chat()?.status === "running" || chat()?.status === "waiting" || sending() !== null;

  const model = createMemo<ModelRef | null>(() => {
    const current = chat();
    if (!current) return currentModel();
    const remembered = storedModel();
    if (remembered?.harness === current.harness && pickedIn() === key()) return remembered;
    return { harness: current.harness, model: current.model, ...(current.effort ? { effort: current.effort } : {}) };
  });
  const pickModel = (ref: ModelRef) => {
    setStoredModel(ref);
    setPickedIn(key());
    // A chat keeps its harness: another one starts a new chat for this film. The old one stays in Chat's history.
    if (chat() && chat()!.harness !== ref.harness) {
      setFilmChats(Object.fromEntries(Object.entries(filmChats()).filter(([film]) => film !== dir())));
    }
  };
  const pickEffort = (effort: string | undefined) => {
    const ref = model();
    if (!ref) return;
    setStoredEffort(ref, effort);
    setPickedIn(key());
  };

  const open = (film: string, shown: boolean) => setAgentOpen({ ...agentOpen(), [film]: shown });

  const blocked = () => creating() ? "Creating the shot…" : blockedReason(model());
  const addExample = (prompt: string) => {
    const from = key();
    const { text } = draft(from);
    if (!text.endsWith(prompt)) setDraftText(from, text ? `${text}\n${prompt}` : prompt);
  };

  /** Sends to the film's chat and shows the reply in place. */
  const ask = async (film: string, text: string, attachments: string[], ref = model()) => {
    if (!ref) throw new Error(blockedReason(null) ?? "No agent is ready.");
    open(film, true);
    setSendCount((count) => count + 1);
    const id = await send({ projectId: project.id(), cwd: project.dir(), chatId: chatOf(film)?.id ?? null, text, attachments, model: ref });
    setFilmChats({ ...filmChats(), [film]: id });
  };

  const submit = async () => {
    const ref = model();
    const from = key();
    const { text, attachments } = draft(from);
    if (!ref || creating() || running() || (!text.trim() && attachments.length === 0)) return;
    const skill = check()?.skillDir ?? "";
    let film = dir();
    const fresh = !options.film()?.shots;
    setDraftText(from, "");
    try {
      if (!film) {
        setCreating(true);
        film = (await mainBridge.call(MAIN_CHANNELS.BLENDER_CREATE, { projectDir: project.dir(), skillDir: skill, prompt: text })).dir;
        await options.onCreated(film);
      }
      // Agents only read the command when it is the whole message.
      const command = text.trim() === COMPACT_COMMAND && chatOf(film);
      await ask(film, command ? COMPACT_COMMAND : (fresh ? newShotPrompt : changePrompt)(text.trim(), film, skill), attachmentPaths(attachments), ref);
      setDraftAttachments(from, []);
    } catch (error) {
      // Nothing typed is lost. Once the film exists the draft belongs to it, so trying again makes no second film.
      const back = film ?? from;
      setDraftText(back, text);
      setDraftAttachments(back, attachments);
      if (back !== from) clearDraft(from);
      toast.error(film ? "Could not send" : "Could not create the shot", { description: (error as Error).message });
    } finally {
      setCreating(false);
    }
  };

  const stop = () => {
    const id = chatId();
    if (id) interrupt(id).catch((error: Error) => toast.error("Could not stop", { description: error.message }));
  };
  const answer = (answers: Record<string, string[]> | "skip") => {
    const id = chatId();
    const request = transcript().pending;
    if (!id || !request) return;
    respond(id, request.id, answers === "skip" ? "skip" : { answers }).catch((error: Error) => toast.error("Could not answer", { description: error.message }));
  };

  return { key, chatId, items, transcript, sendCount, creating, running, waiting, blocked, addExample, model, pickModel, pickEffort, open, ask, submit, stop, answer };
}

export function BlenderComposer(props: { agent: BlenderAgent; placeholder: string }) {
  const current = () => draft(props.agent.key());
  return (
    <Composer
      text={current().text}
      attachments={current().attachments}
      onText={(text) => setDraftText(props.agent.key(), text)}
      onAttachments={(attachments) => setDraftAttachments(props.agent.key(), attachments)}
      running={props.agent.running()}
      waiting={props.agent.waiting()}
      blocked={props.agent.blocked()}
      model={props.agent.model()}
      onModel={props.agent.pickModel}
      onEffort={props.agent.pickEffort}
      placeholder={props.placeholder}
      autofocus={false}
      onSend={() => void props.agent.submit()}
      onStop={props.agent.stop}
    />
  );
}

/** What the agent said about this film, and the question it is waiting on. */
export function BlenderConversation(props: { agent: BlenderAgent }) {
  return (
    <>
      <Show
        when={props.agent.items().length > 0}
        fallback={<p class="flex flex-1 items-center justify-center px-8 text-center text-xs leading-4 text-muted-foreground">No messages about this shot yet. Describe a change below.</p>}
      >
        <Transcript items={props.agent.items()} sendCount={props.agent.sendCount()} chatKey={props.agent.chatId() ?? props.agent.key()} running={props.agent.running()} waiting={props.agent.waiting()} />
      </Show>
      <Show when={props.agent.transcript().pending}>
        {(request) => (
          // Scrolls in a short window, so the composer and its Stop stay in view.
          <div class="min-h-0 overflow-y-auto">
            <QuestionCard request={request()} onSubmit={props.agent.answer} onSkip={() => props.agent.answer("skip")} />
          </div>
        )}
      </Show>
    </>
  );
}
