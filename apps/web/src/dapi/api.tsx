/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createEffect, createContext, useContext, onCleanup } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { useWorld } from "@orbital/koota-solid";
import { Project } from "@orbital/runtime";
import { DapiError } from "@orbital/dapi";
import { useProject } from "@/context/project";
import { useEngineContext } from "@/engine";
import { rememberProject } from "@/lib/db";
import { isLegacyDesktop, legacyProjectRequest } from "@/lib/desktop";
import { openProjectFolder } from "@/projects";
import { projectRoute } from "@/hooks/use-project-route";
import { useFullscreenState } from "@/hooks/use-fullscreen-state";
import { assert } from "@/utils/common";
import { toolBridge } from "./bridge";
import { handlers } from "./handlers";
import { editorSession, requireEditorSession, setEditorSession } from "./session";
import { activateDashboardChat } from "@/agent-chat/store";

import type { JSX, Accessor } from "solid-js";
import type { ContextFactory } from "./bridge";

type EditorApiContextValue = {
  isFullscreen: Accessor<boolean>;
  isDesktop: boolean;
};

const EditorApiContext = createContext<EditorApiContextValue>();

const OPEN_WAIT_MS = 20_000;

/** Resolves once the editor has the project in `dir` up, so the next tool finds it. */
async function opened(dir: string, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + OPEN_WAIT_MS;
  while (editorSession()?.project.dir() !== dir && Date.now() < deadline) {
    signal.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (editorSession()?.project.dir() !== dir) throw new DapiError("no-project", `Could not load ${dir} in the editor.`);
}

/**
 * Registers the tool handlers for as long as the app runs. Every tool is
 * reachable whether or not a project is open; the ones that need one read
 * the session slot (see ./session) per call and fail with a clear error —
 * or, for `context`, report that nothing is open. Renders nothing; must sit
 * inside the router tree for `useNavigate`.
 */
export function EditorApi() {
  const navigate = useNavigate();

  const context: ContextFactory = (signal) => ({
    session: editorSession,
    requireSession: requireEditorSession,
    signal,
    app: {
      async openProject(dir, existing) {
        const project = await openProjectFolder(dir, undefined, existing);
        navigate(projectRoute(project.id || project.name));
        await opened(project.dir, signal);
        return { id: project.id, name: project.displayName, dir: project.dir };
      },
    },
  });

  onCleanup(toolBridge.register(handlers, context));
  return null;
}

/**
 * Publishes the editor session for the tool handlers while the project is
 * open, and provides the editor UI's own view of the app shell (fullscreen
 * state, desktop-ness). Mounted per project page.
 */
export function EditorApiProvider(props: { children: JSX.Element }) {
  const project = useProject();
  const isFullscreen = useFullscreenState();
  const world = useWorld();
  const engine = useEngineContext();

  let remembered: string | undefined;
  createEffect(() => {
    if (!window.desktop || project.id() !== world.get(Project)?.id) return;

    const session = { world, project, engine };
    setEditorSession(session);
    onCleanup(() => setEditorSession(null));
    if (!isLegacyDesktop()) return;

    if (editorSession() === session) activateDashboardChat();

    const dir = project.dir();
    if (remembered !== dir) {
      remembered = dir;
      const id = project.id();
      // DAPI opens from the native host. The old renderer is gone by the
      // time the switch completes, so update Recent from the active editor.
      void legacyProjectRequest("projects:current", undefined).then(async (info) => {
        if (info?.id === id && info.dir === dir) await rememberProject(info);
      }).catch(() => console.error("Could not update recent projects."));
    }
  });

  return (
    <EditorApiContext.Provider value={{ isFullscreen, isDesktop: !!window.desktop }}>
      {props.children}
    </EditorApiContext.Provider>
  );
}

export function useEditorApi() {
  const ctx = useContext(EditorApiContext);
  assert(ctx, "useEditorApi must be used within EditorApiProvider");
  return ctx;
}
