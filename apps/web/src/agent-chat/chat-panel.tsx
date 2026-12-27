/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The chat for the open project: header (tabs and actions), transcript,
// the question card when one is pending, and the composer at the bottom.
// The panel is a view over the module-level store; it can be unmounted
// (tab switch, page change) without touching a running turn.

import { Show, createEffect, createMemo, createSignal } from "solid-js";
import { toast } from "somoto";

import { Button } from "@/components/ui/button";
import { useProject } from "@/context/project";
import { downloadDesktopApp } from "@/lib/desktop-app";

import { COMPACT_COMMAND, type ModelRef } from "@orbital/agent-chat";

import { attachmentPaths } from "./attachments";
import { Composer } from "./composer";
import { HeaderActions } from "./header-actions";
import { QuestionCard } from "./question-card";
import { RecentChats } from "./recent-chats";
import { SidebarTabs } from "./sidebar-tabs";
import {
  activeChatId,
  blockedReason,
  chatState,
  clearDraft,
  currentModel,
  draft,
  draftKey,
  ensureConnected,
  interrupt,
  openChat,
  refreshChats,
  respond,
  send,
  setActiveChat,
  setDraftAttachments,
  setDraftText,
  setStoredEffort,
  setStoredModel,
  storedModel,
  summaryOf,
  transcriptOf,
} from "./store";
import { Transcript } from "./transcript";
import { videoSkillPrompt } from "./video-skills";
import { setVideoSkillFor, videoSkillFor } from "./video-skill-state";

/** The chat (or draft key) the last model or effort pick was made in; elsewhere a chat shows its own. */
const [pickedIn, setPickedIn] = createSignal<string | null>(null);

export function ChatPanel() {
  const project = useProject();
  ensureConnected();

  createEffect(() => void refreshChats(project.id()));

  const chatId = createMemo(() => activeChatId(project.id()));
  createEffect(() => {
    const id = chatId();
    if (id) openChat(id);
  });

  const transcript = createMemo(() => transcriptOf(chatId()));
  const summary = createMemo(() => summaryOf(project.id(), chatId()));
  const key = createMemo(() => draftKey(project.id(), chatId()));
  const current = createMemo(() => draft(key()));
  const optimistic = () => chatState.sending[key()] ?? null;
  const items = createMemo(() => {
    const pending = optimistic();
    return pending ? [...transcript().items, pending] : transcript().items;
  });

  const running = () => summary()?.status === "running" || summary()?.status === "waiting" || optimistic() !== null;
  const waiting = () => transcript().pending !== null;
  const empty = () => items().length === 0;

  // The composer's model: in a chat, a pick made there (same harness), else
  // the chat's own model and effort; in a draft, whatever is remembered and ready.
  const model = createMemo<ModelRef | null>(() => {
    const chat = summary();
    const remembered = storedModel();
    if (chat) {
      if (remembered && remembered.harness === chat.harness && pickedIn() === chat.id) return remembered;
      return { harness: chat.harness, model: chat.model, ...(chat.effort ? { effort: chat.effort } : {}) };
    }
    return currentModel();
  });

  const [sendCount, setSendCount] = createSignal(0);

  const handleModel = (ref: ModelRef) => {
    setStoredModel(ref);
    setPickedIn(key());
    const chat = summary();
    // A chat keeps its harness: another harness means a new draft, with the
    // typed text carried over.
    if (chat && chat.harness !== ref.harness && !empty()) {
      const carried = current();
      setActiveChat(project.id(), null);
      const next = draftKey(project.id(), null);
      setDraftText(next, carried.text);
      setDraftAttachments(next, carried.attachments);
      clearDraft(key());
    }
  };
  const handleEffort = (effort: string | undefined) => {
    const ref = model();
    if (!ref) return;
    setStoredEffort(ref, effort);
    setPickedIn(key());
  };

  const handleCompact = () => {
    const id = chatId();
    const ref = model();
    if (!id || !ref) return;
    send({ projectId: project.id(), cwd: project.dir(), chatId: id, text: COMPACT_COMMAND, attachments: [], model: ref }).catch((error: Error) =>
      toast.error("Could not compact", { description: error.message }),
    );
  };

  const handleSend = () => {
    const ref = model();
    const { text, attachments } = current();
    if (!ref || (!text.trim() && attachments.length === 0)) return;
    // Agents only read the command when it is the whole message.
    if (text.trim() === COMPACT_COMMAND && chatId() && attachments.length === 0) {
      setDraftText(key(), "");
      return handleCompact();
    }
    const sendKey = key();
    // Keep attachment previews alive until the request succeeds. A failed send
    // restores the same draft objects so the user can retry without re-picking
    // the files.
    setDraftText(sendKey, "");
    setSendCount((count) => count + 1);
    send({
      projectId: project.id(),
      cwd: project.dir(),
      chatId: chatId(),
      text: `${videoSkillPrompt(videoSkillFor(project.id()))}${text}`,
      attachments: attachmentPaths(attachments),
      model: ref,
    }).then(() => {
      setDraftAttachments(sendKey, []);
    }).catch((error: Error) => {
      // Nothing typed is lost: the draft comes back with the error.
      setDraftText(sendKey, text);
      setDraftAttachments(sendKey, attachments);
      toast.error("Could not send", { description: error.message });
    });
  };

  const handleStop = () => {
    const id = chatId();
    if (!id) return;
    interrupt(id).catch((error: Error) => toast.error("Could not stop", { description: error.message }));
  };

  const answer = (answers: Record<string, string[]> | "skip") => {
    const id = chatId();
    const request = transcript().pending;
    if (!id || !request) return;
    respond(id, request.id, answers === "skip" ? "skip" : { answers }).catch((error: Error) =>
      toast.error("Could not answer", { description: error.message }),
    );
  };

  return (
    <div class="flex flex-1 min-h-0 flex-col">
      <div class="flex h-12 shrink-0 items-center border-y border-border px-4 [[data-platform=win32]_&]:border-t-0">
        <SidebarTabs />
        <HeaderActions
          projectId={project.id()}
          chatId={chatId()}
          usage={transcript().usage}
          harness={summary()?.harness}
          running={running()}
          onCompact={handleCompact}
          onNewChat={() => setActiveChat(project.id(), null)}
          onOpenChat={(id) => setActiveChat(project.id(), id)}
        />
      </div>

      <Transcript items={items()} sendCount={sendCount()} chatKey={chatId() ?? "draft"} running={running()} waiting={waiting()} />

      <Show when={transcript().pending}>
        {(request) => <QuestionCard request={request()} onSubmit={answer} onSkip={() => answer("skip")} />}
      </Show>

      <Show when={chatId() === null}>
        <RecentChats projectId={project.id()} onOpen={(id) => setActiveChat(project.id(), id)} />
      </Show>
      <Show when={chatState.connection === "unavailable"}>
        <div class="mx-4 mb-2 flex shrink-0 items-center justify-end">
          <Button variant="secondary" size="small" onClick={() => downloadDesktopApp("chat_panel")}>
            Get desktop app
          </Button>
        </div>
      </Show>

      <Composer
        text={current().text}
        attachments={current().attachments}
        onText={(text) => setDraftText(key(), text)}
        onAttachments={(attachments) => setDraftAttachments(key(), attachments)}
        running={running()}
        waiting={waiting()}
        blocked={blockedReason(model())}
        model={model()}
        onModel={handleModel}
        onEffort={handleEffort}
        videoSkill={videoSkillFor(project.id())}
        onVideoSkill={(selection) => setVideoSkillFor(project.id(), selection)}
        onSend={handleSend}
        onStop={handleStop}
      />
    </div>
  );
}
