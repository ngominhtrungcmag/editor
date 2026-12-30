/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from "vitest";
import { setEditorSession, type EditorSession } from "@/dapi/session";
import type { ChatSummary } from "@orbital/agent-chat";

const { request, unsubscribe, open, filmHarness } = vi.hoisted(() => {
  const unsubscribe = vi.fn();
  return { request: vi.fn(), unsubscribe, open: vi.fn(() => unsubscribe), filmHarness: vi.fn(() => true) };
});

vi.mock("@/init", () => ({ store: { define: (_key: string, initial: unknown) => ({ value: initial }) } }));
vi.mock("@/lib/desktop", () => ({ isLegacyDesktop: () => true }));
vi.mock("@/lib/film-harness", () => ({ filmHarness }));
vi.mock("@/lib/store", () => ({
  createStoredSignal: ({ value }: { value: unknown }) => [() => value, (next: unknown) => { value = next; }],
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/hooks/use-project-route", () => ({}));
vi.mock("./attachments", () => ({ attachmentFromPath: vi.fn() }));
vi.mock("./connection", () => ({
  hasHost: () => true,
  client: { state: "open", request, open, connect() {}, onState() {}, onHarnesses() {} },
}));

import { activateDashboardChat, activeChatId, autoCompact, cancelDashboardChat, chatState, draft, forgetClearedChats, openChat, refreshChats, send, setActiveChat, setAutoCompact, setDraftText, stageDashboardChat, startChat } from "./store";
import { ASSETS_SIDEBAR_WIDTH, CHAT_SIDEBAR_WIDTH, leftSidebarWidth, setSidebarTab, sidebarTab } from "./store";
import { videoSkillFor } from "./video-skill-state";
import { DEFAULT_VIDEO_SKILL } from "./video-skills";

const summary = (id: string, projectId: string): ChatSummary => ({
  id, projectId, harness: "claude", model: "fixture", status: "idle", title: id, createdAt: 1, updatedAt: 1,
});

it("shows Assets at its normal width with Film disabled and remembers the Film selection", () => {
  setSidebarTab("film");
  expect(sidebarTab()).toBe("film");
  filmHarness.mockReturnValue(false);
  expect(sidebarTab()).toBe("assets");
  expect(leftSidebarWidth()).toBe(ASSETS_SIDEBAR_WIDTH);
  filmHarness.mockReturnValue(true);
  expect(sidebarTab()).toBe("film");
  expect(leftSidebarWidth()).toBe(CHAT_SIDEBAR_WIDTH);
  setSidebarTab("assets");
  vi.unstubAllGlobals();
});

it("refreshes the visible history after a partial clear and ignores stale list replies", async () => {
  const removed = summary("removed", "project");
  const remaining = summary("remaining", "project");
  const other = summary("other-chat", "other");
  request.mockResolvedValueOnce([removed, remaining]).mockResolvedValueOnce([other]);
  await refreshChats("project");
  await refreshChats("other");
  setActiveChat("project", removed.id);
  setDraftText(removed.id, "old chat draft");
  setDraftText(remaining.id, "keep this draft");
  openChat(removed.id);

  const pending = Promise.withResolvers<ChatSummary[]>();
  request.mockReturnValueOnce(pending.promise);
  const refresh = refreshChats("project");
  await Promise.resolve();
  forgetClearedChats("project", [removed.id]);
  pending.resolve([removed, remaining]);
  await refresh;

  expect(chatState.lists.project).toEqual([remaining]);
  expect(chatState.lists.other).toEqual([other]);
  expect(activeChatId("project")).toBe(remaining.id);
  expect(draft(removed.id).text).toBe("");
  expect(draft(remaining.id).text).toBe("keep this draft");
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it.each(["antigravity", "opencode2"] as const)("consumes the %s dashboard prompt only for its activated project", async (harness) => {
  const storage = new Map<string, string>();
  const documentGeneration = crypto.randomUUID();
  const location = { hash: "" };
  vi.stubGlobal("window", {
    location,
    __orbitalDocument: documentGeneration,
    sessionStorage: {
      getItem: storage.get.bind(storage),
      setItem: storage.set.bind(storage),
      removeItem: storage.delete.bind(storage),
    },
  });
  request.mockReset().mockResolvedValue({ chatId: "activated" });
  const project = { id: "activated-project", dir: "/project/a", name: "A", displayName: "A", entry: "index.tsx", draft: false, modifiedAt: "", createdAt: "" };
  const options = { project, text: "dashboard prompt", attachments: [], model: { harness, model: "fixture" } };
  const mount = (dir: string) => setEditorSession({ project: { id: () => project.id, dir: () => dir } } as EditorSession);
  const route = (id: string) => { location.hash = `#/projects/${project.id}?chatHandoff=${id}`; };
  try {
    const cancelled = stageDashboardChat(options);
    cancelDashboardChat(cancelled);
    mount(project.dir);
    route(cancelled);
    activateDashboardChat();
    const wrongFolder = stageDashboardChat(options);
    mount("/project/b");
    route(wrongFolder);
    activateDashboardChat();
    const accepted = stageDashboardChat(options);
    setEditorSession(null);
    route(accepted);
    activateDashboardChat();
    await Promise.resolve();
    expect(request).not.toHaveBeenCalled();

    mount(project.dir);
    activateDashboardChat();
    activateDashboardChat();
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith("turn.send", {
      projectId: project.id, cwd: project.dir, documentGeneration, text: options.text, model: options.model,
    });
  } finally {
    setEditorSession(null);
    vi.unstubAllGlobals();
  }
});

it("starts a dashboard chat with its video setup, and drafts only the typed text on failure", async () => {
  const project = { id: "setup", dir: "/setup" };
  const model = { harness: "claude", model: "fixture" } as const;
  const videoSkill = { ...DEFAULT_VIDEO_SKILL, workflow: "social-short", format: "9:16" } as const;
  request.mockReset().mockRejectedValueOnce(new Error("offline"));
  await startChat({ project, text: "my prompt", attachments: [], model, videoSkill });
  expect(request.mock.calls[0]![1].text).toMatch(/^\[Orbital video skill\]\nWorkflow: Social short[\s\S]*\nmy prompt$/);
  expect(videoSkillFor("setup")).toEqual(videoSkill);
  expect(draft("new:setup").text).toBe("my prompt");

  // Setup off at home sends the prompt as typed and leaves the project's own setup alone.
  request.mockRejectedValueOnce(new Error("offline"));
  await startChat({ project, text: "plain", attachments: [], model, videoSkill: DEFAULT_VIDEO_SKILL });
  expect(request.mock.calls[1]![1].text).toBe("plain");
  expect(videoSkillFor("setup")).toEqual(videoSkill);
});

it("asks for auto-compaction only once it is turned on", async () => {
  const turn = { projectId: "compact", cwd: "/compact", chatId: null, text: "hi", attachments: [], model: { harness: "claude", model: "fixture" } } as const;
  request.mockReset().mockRejectedValue(new Error("offline"));
  expect(autoCompact()).toBe(false);
  await expect(send({ ...turn, attachments: [] })).rejects.toThrow("offline");
  expect(request.mock.calls[0]![1]).not.toHaveProperty("autoCompact");

  setAutoCompact(true);
  await expect(send({ ...turn, attachments: [] })).rejects.toThrow("offline");
  expect(request.mock.calls[1]![1].autoCompact).toBe(true);
  setAutoCompact(false);
});
