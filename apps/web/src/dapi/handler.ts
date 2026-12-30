/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { Accessor } from "solid-js";
import type { ByokImportRequest, ByokImportedFile, ByokTarget, ProductionCompareRequest, ProductionCompareResult, ProductionFramesRequest, ProductionFramesResult, ProductionVideoFramesRequest, ProductionVideoFramesResult, ToolArgs, ToolName, ToolResult } from "@orbital/dapi";
import type { EditorSession } from "./session";

/**
 * What every handler gets besides its arguments. Built per call by the
 * bridge from what the app shell provides (see ./api), so handlers are plain
 * functions with no Solid in them.
 */
export type ToolContext = {
  /** The open project's session, or null at the dashboard. */
  session: Accessor<EditorSession | null>;
  /** The session, or a `no-project` error the caller can act on. */
  requireSession(): EditorSession;
  /** Fires when the caller cancels or goes away before the reply. */
  signal: AbortSignal;
  /** Best-effort phase telemetry for the main-process watchdog. */
  reportPhase?(phase: string): void;
  /** What only the app shell can do: navigate. */
  app: {
    openProject(dir: string, existing?: boolean): Promise<ToolResult<"open">>;
  };
};

export type ToolHandler<N extends ToolName> = (args: ToolArgs<N>, ctx: ToolContext) => Promise<ToolResult<N>>;

/** The tools the renderer answers; the rest run in the main process. */
export type ServedToolName = Exclude<ToolName, "logs" | "notes" | "report" | "window" | "production" | "shot">;

export type Handlers = { readonly [N in ServedToolName]: ToolHandler<N> };

/** Calls only the desktop main process makes; not tools, so not in the catalog. */
export type InternalHandlers = {
  readonly byok_target: (args: { output?: string }, ctx: ToolContext) => Promise<ByokTarget>;
  readonly byok_import: (args: ByokImportRequest, ctx: ToolContext) => Promise<ByokImportedFile[]>;
  readonly production_frames: (args: ProductionFramesRequest, ctx: ToolContext) => Promise<ProductionFramesResult>;
  readonly production_video_frames: (args: ProductionVideoFramesRequest, ctx: ToolContext) => Promise<ProductionVideoFramesResult>;
  readonly production_compare: (args: ProductionCompareRequest, ctx: ToolContext) => Promise<ProductionCompareResult>;
};
