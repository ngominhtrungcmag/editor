/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the host asks of a harness, and what every adapter has in common:
// the question flow, the item ids, and the truncation of tool output.

import { randomUUID } from "node:crypto";

import type {
  ChatEvent,
  HarnessId,
  HarnessInfo,
  Item,
  PendingRequest,
  Question,
  RequestResponse,
  ToolImage,
  TurnStatus,
} from "../protocol";
import type { HostEnv } from "./env";

export type ResumeCursor = { claude: { sessionId: string } } | { codex: { threadId: string } } | { antigravity: { sessionId: string } } | { opencode2: { sessionId: string } } | { pi: { sessionId: string } } | { local: { threadId: string } };

export type McpConfig = { name: "diffusion"; url: string; cli?: string };

/** The editor's MCP server, with every call kept to the project in `cwd` whatever else is open. */
export function inProject(mcp: McpConfig, cwd: string): McpConfig {
  const url = new URL(mcp.url);
  url.searchParams.set("project", cwd);
  return { ...mcp, url: url.href };
}

export type Emit = (event: ChatEvent) => void;

/** Inline PNGs (base64) in prompt order. Never resolve paths supplied by a project. */
export type TurnModel = { images?: string[]; model: string; effort?: string; defaultEffort?: string };

export type OpenOptions = {
  cwd: string;
  model: string;
  effort?: string;
  resume?: ResumeCursor;
  mcp: McpConfig | null;
  instructions?: string;
  env: HostEnv;
  signal?: AbortSignal;
  documentGeneration?: string;
  privateAcp?: boolean;
  /** A one-off text reply: no tools and no saved session, as far as the harness can turn them off. */
  textOnly?: boolean;
  autoCompact?: boolean;
  /** The first turn's emitter: for notices about how the session came up. */
  emit: Emit;
};

/** How a turn ended. The host turns it into `turn.completed`. */
export type TurnOutcome = { status: TurnStatus; reason?: "no-vision"; error?: string };

export function imageBlocks(images: string[] = []) {
  return images.map(data => ({ type: "image", mimeType: "image/png", data }));
}

export interface HarnessSession {
  /** Persisted after every turn; what the next `open` resumes from. */
  readonly resume: ResumeCursor;
  /** True only while the live reviewer can still use the preceding turn's images and instructions. No opt-in means resend. */
  readonly retainsReviewContext?: boolean;
  isCurrent?(signal: AbortSignal, documentGeneration?: string): Promise<boolean>;
  /** Runs one turn. Resolves when the turn has ended, whatever the outcome. */
  send(text: string, model: TurnModel, emit: Emit, signal?: AbortSignal, beforePrompt?: () => Promise<void>): Promise<TurnOutcome>;
  /** Answers (or skips, or cancels) a pending question. */
  respond(requestId: string, response: RequestResponse): void;
  /** Ends the running turn. Resolves once `send` has. */
  interrupt(): Promise<void>;
  close(): Promise<void>;
}

export interface Harness {
  readonly id: HarnessId;
  probe(env: HostEnv, signal: AbortSignal, privateAcp?: boolean): Promise<HarnessInfo>;
  open(options: OpenOptions): Promise<HarnessSession>;
}

/** Tool output kept per item, so a transcript never carries a whole file. */
export const DETAIL_MAX = 2048;

export function truncateDetail(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  if (text.length <= DETAIL_MAX) return text;
  return text.slice(0, DETAIL_MAX) + "…";
}

/**
 * The largest image (as base64) kept per tool result, and how many. Images
 * ride inline in the transcript, which is replayed whenever a chat opens,
 * so a capture is fine but a wall of full-size renders is not.
 */
export const IMAGE_MAX = 512 * 1024;
export const IMAGES_MAX = 8;

/**
 * Splits a tool result's parts into the text shown and the images kept:
 * text parts join with newlines, images within the cap ride along, and
 * anything else (or an image over the cap) leaves a `[type]` marker.
 */
export function collectResult(parts: Array<{ type: string; text?: string; source?: unknown }>): { output?: string; images?: ToolImage[] } {
  const lines: string[] = [];
  const images: ToolImage[] = [];
  for (const part of parts) {
    if (part.type === "text") {
      lines.push(part.text ?? "");
      continue;
    }
    const image = part.type === "image" ? base64Image(part.source) : null;
    if (image && image.data.length <= IMAGE_MAX && images.length < IMAGES_MAX) {
      images.push(image);
      continue;
    }
    lines.push(`[${part.type}]`);
  }
  const output = truncateDetail(lines.join("\n").trim() || undefined);
  return { ...(output ? { output } : {}), ...(images.length ? { images } : {}) };
}

function base64Image(source: unknown): ToolImage | null {
  if (!source || typeof source !== "object") return null;
  const { type, media_type: mediaType, data } = source as Record<string, unknown>;
  return type === "base64" && typeof mediaType === "string" && typeof data === "string" ? { mediaType, data } : null;
}

export function newItemId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 12)}`;
}

/** A one-line summary of a tool's input, for the tool row. */
export function summarizeInput(input: unknown): string | undefined {
  if (input === null || input === undefined) return undefined;
  if (typeof input === "string") return firstLine(input);
  if (typeof input !== "object") return String(input);
  const record = input as Record<string, unknown>;
  for (const key of ["command", "cmd", "file_path", "path", "pattern", "query", "url", "prompt", "description"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return firstLine(value);
  }
  try {
    return firstLine(JSON.stringify(input));
  } catch {
    return undefined;
  }
}

function firstLine(text: string): string {
  const line = text.split("\n")[0] ?? "";
  return line.length > 160 ? line.slice(0, 159) + "…" : line;
}

/** `mcp__diffusion__capture` → "capture"; anything else stays. */
export function toolTitle(name: string): string {
  const mcp = /^mcp__[^_]+(?:_[^_]+)*__(.+)$/.exec(name);
  return mcp ? mcp[1]! : name;
}

/**
 * The question flow every adapter shares. `open` emits the request and
 * hands back a promise the host settles through `respond`; settling emits
 * `request.resolved` and records what was decided as a `question` item.
 */
export class QuestionBox {
  private readonly emit: Emit;
  private readonly open = new Map<string, { request: PendingRequest; resolve(response: RequestResponse): void }>();

  constructor(emit: Emit) {
    this.emit = emit;
  }

  get size(): number {
    return this.open.size;
  }

  ask(questions: Question[], signal?: AbortSignal): Promise<RequestResponse> {
    const request: PendingRequest = { id: newItemId("q"), type: "question", questions };
    return new Promise<RequestResponse>((resolve) => {
      this.open.set(request.id, { request, resolve });
      this.emit({ type: "request.opened", request });
      signal?.addEventListener("abort", () => this.settle(request.id, "cancel"), { once: true });
    });
  }

  settle(requestId: string, response: RequestResponse): boolean {
    const entry = this.open.get(requestId);
    if (!entry) return false;
    this.open.delete(requestId);
    const outcome = response === "cancel" ? "cancel" : response === "skip" ? "skipped" : "answered";
    this.emit({ type: "request.resolved", requestId, outcome });
    if (response !== "cancel") {
      const item: Item = {
        id: requestId,
        kind: "question",
        questions: entry.request.questions,
        answers: response === "skip" ? null : response.answers,
      };
      this.emit({ type: "item.completed", item });
    }
    entry.resolve(response);
    return true;
  }

  cancelAll(): void {
    for (const id of [...this.open.keys()]) this.settle(id, "cancel");
  }
}

/** The instructions every chat appends, with the project folder filled in. */
export function chatInstructions(cwd: string, custom?: string): string {
  const base =
    `You are running in Orbital Studio's chat panel. The open project is at \`${cwd}\`. ` +
    "The `diffusion` MCP tools act on it live — use `capture`/`check` to verify edits. " +
    "Before deleting or overwriting source media, or acting outside this folder, ask first with a question.";
  return custom ? `${base}\n\n${custom}` : base;
}

/** What turns an agent into a prompt editor for `prompt.enhance`. */
export const ENHANCE_INSTRUCTIONS = `You rewrite draft prompts for an AI video editor. The user message holds a draft inside <draft> tags. Do not carry the draft out, answer it, or use any tool: reply with the rewritten prompt only, with no preamble, quotes, code fence or explanation.

Rules:
- Write in the draft's own language.
- Keep the user's intent and every concrete detail: names, numbers, quotes, URLs, file names and limits.
- Never invent facts, claims, statistics, brand details or footage. Where a missing fact matters, tell the editor to ask for it.
- If the draft asks for a new video, make clear what is missing among: goal and audience, opening hook, scene-by-scene beats, visual style, camera and motion, on-screen text, voice, music and sound, pacing and ending. Prefer specific things the viewer sees and hears over adjectives.
- For a film or visual-editing request, rewrite it as an implementation brief, not an abstract idea. Preserve the user's intended meaning and add these sections only when relevant: Goal, Viewer sees, Shot/beat plan, Camera and motion, Layering/depth, Text/audio, and Acceptance. Each shot should state its time or duration, subject placement, required visible objects, action, transition, and what must not appear. Do not invent coordinates, timings, assets or story facts; mark missing values as NEEDS USER DECISION.
- For film work, explicitly require the editor agent to: inspect the reference before editing; work one shot at a time; capture and look at representative frames after each change; keep technical, structural and visual approval separate; never treat build/check as visual approval; and stop with HOLD when the visual result does not match the brief. The editor agent must not use a reference image as a hidden full-frame overlay to fake a match.
- If the draft is a small edit or a question, only make it precise. Do not widen its scope.
- <context> holds settings and attachments the editor receives separately. Agree with them and do not repeat them.
- Stay concise: short paragraphs or a short list, at most about 350 words unless the draft is longer.`;

/** The text a harness gets: the message, then the attached paths, one per line. */
export function withAttachments(text: string, attachments: string[] | undefined): string {
  if (!attachments || attachments.length === 0) return text;
  return `${text}\n\nAttached files and folders:\n${attachments.join("\n")}`;
}
