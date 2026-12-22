/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { DAPI_WIRE, DapiError, isDapiError } from "@orbital/dapi";
import { isLegacyDesktop, legacyProjectRequest } from "@/lib/desktop";
import { LEGACY_MEDIA_BYTES } from "./lib/transfer-limit";
import { trackLegacyOperation, withLegacyProjectSwitch } from "@/projects/pending";

import type { ByokImportRequest, DapiCall, DapiCancel, DapiProgress, DapiReply } from "@orbital/dapi";
import type { Handlers, InternalHandlers, ServedToolName, ToolContext } from "./handler";

const MEDIA_TOOLS = new Set(["capture", "grab", "filmstrip", "waveform", "export", "generate", "job", "transcribe", "listen"]);
const MEDIA_CHUNK = 8192;

/** Builds the per-call context; the bridge supplies the abort signal. */
export type ContextFactory = (signal: AbortSignal) => ToolContext;

/**
 * Answers renderer tools for the MCP server in main. Main validated the
 * arguments against the catalog before sending them; this side runs the
 * handler and replies, honouring cancels. Calls that arrive before the
 * handlers register (page bootstrap) are held and answered on registration.
 */
class ToolBridge {
  private handlers: (Handlers & InternalHandlers) | null = null;
  private context: ContextFactory | null = null;
  private media?: { id: string; json: string; offset: number; expires: number };
  private byokImport?: {
    id: string;
    metadata: Omit<ByokImportRequest, "files">;
    files: (ByokImportRequest["files"][number] & { offset: number })[];
  };
  private held: DapiCall[] = [];
  private readonly inFlight = new Map<string, AbortController>();

  constructor() {
    // Bind eagerly so calls during page bootstrap are caught rather than
    // silently dropped before the handlers register.
    window.desktop?.on(DAPI_WIRE.CALL, (payload) => void this.dispatch(payload as DapiCall));
    window.desktop?.on(DAPI_WIRE.CANCEL, (payload) => {
      const { id } = payload as DapiCancel;
      if (isLegacyDesktop()) {
        this.held = this.held.filter((call) => call.id !== id);
        if (this.media?.id === id) this.media = undefined;
      }
      this.inFlight.get(id)?.abort();
    });
  }

  register(handlers: Handlers & InternalHandlers, context: ContextFactory): () => void {
    this.handlers = handlers;
    this.context = context;
    if (isLegacyDesktop()) window.desktop?.send("dapi:ready", null);
    const held = this.held;
    this.held = [];
    for (const call of held) void this.dispatch(call);
    return () => {
      if (this.handlers === handlers) {
        this.handlers = null;
        this.context = null;
        this.byokImport = undefined;
      }
    };
  }

  private async dispatch(call: DapiCall): Promise<void> {
    if (!this.handlers || !this.context) {
      this.held.push(call);
      return;
    }

    const controller = new AbortController();
    this.inFlight.set(call.id, controller);

    let reply: DapiReply;
    try {
      const legacy = isLegacyDesktop();
      if (legacy && call.tool === "open") {
        await withLegacyProjectSwitch(async () => {
          controller.signal.throwIfAborted();
          await legacyProjectRequest("dapi:open", [call.id, (call.args as { dir: string }).dir]);
        });
        return;
      }
      if (legacy && (call.tool as string) === "media:read") {
        reply = { id: call.id, ok: true, data: this.readMedia(call.args) };
      } else if (legacy && (call.tool as string).startsWith("byok:import-")) {
        const data = await this.readByokImport(call.tool, call.args, controller.signal);
        reply = { id: call.id, ok: true, data };
      } else {
        const handler = this.handlers[call.tool as ServedToolName | keyof InternalHandlers];
        if (!handler) throw new Error(`The app has no handler for "${call.tool}"`);
        // Every handler takes its own parsed args; the map's union type cannot
        // express that pairing, so the call site widens.
        const run = handler as (args: unknown, ctx: ToolContext) => Promise<unknown>;
        const context = {
          ...this.context(controller.signal),
          reportPhase: (phase: string) => window.desktop?.send(DAPI_WIRE.PROGRESS, { id: call.id, phase } satisfies DapiProgress),
        };
        const data = legacy && call.tool === "export"
          ? await trackLegacyOperation(() => run(call.args, context))
          : await run(call.args, context);
        controller.signal.throwIfAborted();
        reply = { id: call.id, ok: true, data: legacy && MEDIA_TOOLS.has(call.tool) ? this.stageMedia(call.id, call.tool, data) : data };
      }
    } catch (error) {
      const raw = error instanceof Error ? error.message : "The tool failed.";
      const message = isLegacyDesktop() && new TextEncoder().encode(raw).length > 1024
        ? "The tool failed."
        : raw;
      reply = { id: call.id, ok: false, error: isDapiError(error)
        ? { code: error.code, message, ...(error.details ? { details: error.details } : {}) }
        : { message } };
    } finally {
      this.inFlight.delete(call.id);
    }
    if (!controller.signal.aborted) window.desktop?.send(DAPI_WIRE.REPLY, reply);
  }

  private async readByokImport(tool: string, value: unknown, signal: AbortSignal): Promise<unknown> {
    const args = value as { transfer: string; metadata: Omit<ByokImportRequest, "files">;
      files: { filename: string; mediaType: string; size: number }[];
      index: number; offset: number; bytes: string };
    const ctx = this.context!(signal);
    if (tool === "byok:import-start") {
      const project = ctx.session()?.project;
      if (!project || project.dir() !== args.metadata.projectDir ||
          (args.metadata.projectId && project.id() !== args.metadata.projectId)) {
        throw new DapiError("no-project", "Reopen the destination project to import this result.");
      }
      if (!Array.isArray(args.files) || args.files.length === 0 || args.files.length > 32 ||
          args.files.some(({ size }) => !Number.isSafeInteger(size) || size <= 0) ||
          args.files.reduce((sum, { size }) => sum + size, 0) > 64 * 1024 * 1024) {
        throw new DapiError("invalid-input", "Invalid BYOK media transfer.");
      }
      const pending = {
        id: args.transfer,
        metadata: args.metadata,
        files: args.files.map(({ size, ...file }) => ({ ...file, bytes: new Uint8Array(size), offset: 0 })),
      };
      this.byokImport = pending;
      window.setTimeout(() => {
        if (this.byokImport === pending) this.byokImport = undefined;
      }, 85_000);
      return null;
    }
    const pending = this.byokImport;
    if (!pending || pending.id !== args.transfer) throw new DapiError("not-found", "The BYOK media transfer expired.");
    if (tool === "byok:import-finish") {
      this.byokImport = undefined;
      if (pending.files.some(({ bytes, offset }) => offset !== bytes.length)) {
        throw new DapiError("invalid-input", "The BYOK media transfer was incomplete.");
      }
      return this.handlers!.byok_import({
        ...pending.metadata,
        files: pending.files.map(({ filename, mediaType, bytes }) => ({ filename, mediaType, bytes })),
      }, ctx);
    }
    const file = pending.files[args.index];
    if (tool !== "byok:import-chunk" || !file || args.offset !== file.offset ||
        typeof args.bytes !== "string" || args.bytes.length > 43_692) {
      throw new DapiError("invalid-input", "Invalid BYOK media chunk.");
    }
    const bytes = atob(args.bytes);
    if (!bytes.length || bytes.length > Math.min(32 * 1024, file.bytes.length - file.offset)) {
      throw new DapiError("invalid-input", "Invalid BYOK media chunk length.");
    }
    for (let i = 0; i < bytes.length; i++) file.bytes[file.offset + i] = bytes.charCodeAt(i);
    file.offset += bytes.length;
    return null;
  }

  private stageMedia(id: string, tool: string, data: unknown): { id: string; size: number } {
    let bytes = 0;
    const json = JSON.stringify(data, (_key, value) => {
      if (!(value instanceof Uint8Array)) return value;
      bytes += value.byteLength;
      if (bytes > LEGACY_MEDIA_BYTES) throw new DapiError("unsupported", "The media exceeds the 4 MiB transfer limit.");
      const chunks: string[] = [];
      // Keep intermediate chunks aligned to full base64 triples.
      for (let offset = 0; offset < value.length; offset += 8190) {
        chunks.push(btoa(String.fromCharCode(...value.subarray(offset, offset + 8190))));
      }
      return chunks.join("");
    });
    if ((tool === "transcribe" || tool === "listen") &&
        new TextEncoder().encode(json).byteLength > LEGACY_MEDIA_BYTES) {
      throw new DapiError("unsupported", "The audio result exceeds the 4 MiB transfer limit.");
    }
    if (json.length > Math.ceil(LEGACY_MEDIA_BYTES / 3) * 4 + 8192) {
      throw new DapiError("unsupported", "The media exceeds the transfer limit.");
    }
    this.media = { id, json, offset: 0, expires: Date.now() + 35_000 };
    window.setTimeout(() => {
      if (this.media?.id === id) this.media = undefined;
    }, 35_000);
    return { id, size: json.length };
  }

  private readMedia(args: unknown): string {
    const { id, offset } = args as { id: string; offset: number };
    const media = this.media;
    if (!media || media.expires < Date.now() || media.id !== id || media.offset !== offset) {
      throw new DapiError("not-found", "The media transfer expired.");
    }
    let end = Math.min(offset + MEDIA_CHUNK, media.json.length);
    // Keep surrogate pairs intact when returning chunked JSON.
    const last = media.json.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
    const chunk = media.json.slice(offset, end);
    media.offset += chunk.length;
    if (media.offset === media.json.length) this.media = undefined;
    return chunk;
  }
}

export const toolBridge = new ToolBridge();
