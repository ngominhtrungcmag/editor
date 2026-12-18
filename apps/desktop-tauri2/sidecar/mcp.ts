/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash } from "node:crypto";
import { lstat, mkdtemp, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { DapiError, isByokJobId, isLocalJobId, isLocalModel, toolByName } from "@diffusionstudio/dapi";
import { toCallToolResult, toErrorResult } from "../../../packages/desktop-host/src/dapi/present";
import { mcpInstructions } from "./mcp-docs";
import { reportIssue } from "./report";
import { serveCatalog } from "../../../packages/desktop-host/src/dapi/tools-session";

type CallHost = (method: string, params: unknown) => Promise<unknown>;

const rendererTools = new Set(["context", "check", "fonts", "probe", "open", "logs"]);
const mediaTools = new Set(["capture", "grab", "filmstrip", "waveform"]);
const mediaChunk = 8192;
const mediaBytes = 4 * 1024 * 1024;
const maxResponse = 48 * 1024;
const transcript = toolByName("transcribe");
const listen = toolByName("listen");
const pngMagic = Buffer.from("89504e470d0a1a0a", "hex");
const previewLimit = 8;
type SavedPreview = {
  dir: string; path: string; parent: string; stamp: string; digest: string;
};
// The sidecar processes MCP requests serially.
const previews = new Map<string, SavedPreview>();

async function previewIdentity(path: string, directory = false) {
  const info = await lstat(path, { bigint: true }).catch(() => undefined);
  if (!info) return;
  if (directory && info.isDirectory()) return `${info.dev}:${info.ino}`;
  if (!directory && info.isFile() && info.nlink === 1n) {
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  }
}

async function removePreview(id: string) {
  const preview = previews.get(id)!;
  if (await previewIdentity(preview.dir, true) === preview.parent) {
    if (await previewIdentity(preview.path) === preview.stamp) {
      await unlink(preview.path).catch(() => {});
    }
    await rmdir(preview.dir).catch(() => {});
  }
  previews.delete(id);
}

export async function clearPreviews() {
  for (const id of previews.keys()) await removePreview(id);
}

async function rendererCall(callHost: CallHost, tool: string, args: unknown) {
  const reply = await callHost("dapi:call", { tool, args }) as
    { ok: true; data: unknown } | { ok: false; error: { message: string } };
  if (!reply.ok) throw new Error(reply.error.message);
  return reply.data;
}

async function readMedia(callHost: CallHost, transfer: unknown, signal: AbortSignal, limit = Math.ceil(mediaBytes / 3) * 4 + 8192) {
  const { id, size } = (transfer ?? {}) as { id?: string; size: number };
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) ||
      !Number.isSafeInteger(size) || size <= 0) {
    throw new Error("Invalid preview transfer.");
  }
  if (size > limit) {
    throw new Error(limit === mediaBytes ? "The media exceeds the 4 MiB transfer limit." : "Invalid preview transfer.");
  }
  const chunks: string[] = [];
  for (let offset = 0; offset < size;) {
    signal.throwIfAborted();
    const chunk = await rendererCall(callHost, "media:read", { id, offset });
    const expected = Math.min(mediaChunk, size - offset);
    if (typeof chunk !== "string" ||
        (chunk.length !== expected && !(expected === mediaChunk && chunk.length === mediaChunk - 1))) {
      throw new Error("Invalid preview chunk.");
    }
    chunks.push(chunk);
    offset += chunk.length;
  }
  const json = chunks.join("");
  if (limit === mediaBytes && Buffer.byteLength(json) > mediaBytes) {
    throw new Error("The media exceeds the 4 MiB transfer limit.");
  }
  return JSON.parse(json);
}

function decodeMedia() {
  let bytes = 0;
  return (value: unknown) => {
    if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
      throw new Error("Invalid media data.");
    }
    const image = Buffer.from(value, "base64");
    bytes += image.length;
    if (bytes > mediaBytes) throw new Error("The media exceeds the transfer limit.");
    return image;
  };
}

function decodePng(decode: ReturnType<typeof decodeMedia>, value: unknown): Buffer {
  const image = decode(value);
  if (!image.subarray(0, 8).equals(pngMagic)) throw new Error("Invalid preview PNG.");
  return image;
}

function decodePreview(data: unknown, frames: boolean) {
  const decode = decodeMedia();
  const png = (value: unknown) => decodePng(decode, value);
  if (!frames && data && typeof data === "object" && "png" in data) return { ...data, png: png(data.png) };
  if (!Array.isArray(data) || data.length > 256) throw new Error("Invalid preview frames.");
  return data.map(({ timecode, png: value }) => {
    if (typeof timecode !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(timecode)) {
      throw new Error("Invalid preview timecode.");
    }
    return { timecode, png: png(value) };
  });
}

export async function mcpRequest(params: { body: unknown; version: string }, callHost: CallHost, report = reportIssue) {
  const rpc = params.body as { method?: string; id?: string | number; params?: { name?: string } } | null;
  const server = new McpServer({ name: "diffusion", title: "Orbital Studio", version: params.version },
    rpc?.method === "initialize" ? { instructions: mcpInstructions() } : undefined);

  let outputDir: string | undefined;
  let savedPreview: [string, SavedPreview] | undefined;
  let succeeded = false;
  // The shared transcript presenter permits arbitrary paths and overwrites. This
  // stateless request still uses SDK validation, with an exclusive local write.
  if (rpc?.method === "tools/call" && rpc.params?.name === "transcribe") {
    server.registerTool(transcript.name, { inputSchema: transcript.input, outputSchema: transcript.output },
      async (args, { signal }) => {
        try {
          if (args.output !== undefined) {
            throw new DapiError("unsupported", "Tauri transcripts use a private temporary directory.");
          }
          const transfer = await rendererCall(callHost, transcript.name, args);
          const parsed = transcript.result.safeParse(await readMedia(callHost, transfer, signal, mediaBytes));
          if (!parsed.success) throw new Error("Invalid transcript data.");
          const { segments } = parsed.data;
          const words = segments.reduce((sum, segment) => sum + segment.words.length, 0);
          if (!words) throw new Error("No speech detected.");
          signal.throwIfAborted();
          outputDir = await mkdtemp(join(tmpdir(), "orbital-dapi-"));
          const path = join(outputDir, "transcript.json");
          await writeFile(path, JSON.stringify(parsed.data), { flag: "wx", mode: 0o600 });
          signal.throwIfAborted();
          return toCallToolResult({ output: { path, segments: segments.length, words }, images: [] });
        } catch (error) {
          return toErrorResult(error);
        }
      });
  } else serveCatalog(server, async (tool, args, signal) => {
    if (tool.name === "report") return report(args as Parameters<typeof reportIssue>[0], params.version, signal);
    if (tool.name === "listen") {
      const transfer = await rendererCall(callHost, tool.name, args);
      const parsed = listen.output.safeParse(await readMedia(callHost, transfer, signal, mediaBytes));
      if (!parsed.success || typeof parsed.data.result !== "string") throw new Error("Invalid audio analysis.");
      return parsed.data;
    }
    const input = args as { byok?: boolean; provider?: unknown; id?: unknown;
      model?: string; estimate?: boolean; output?: string };
    if ((tool.name === "logs" && input.byok) ||
        (tool.name === "generate" && input.provider !== undefined) ||
        (tool.name === "job" && isByokJobId(input.id))) {
      throw new DapiError("unsupported", "BYOK is unavailable on the TCP endpoint.");
    }
    if (tool.name === "generate" || tool.name === "job") {
      if (tool.name === "generate"
        ? !input.model || !isLocalModel(input.model) || input.output !== undefined
        : typeof input.id !== "string" || !isLocalJobId(input.id)) {
        throw new DapiError("unsupported", "Tauri DAPI supports local model jobs with the default project destination.");
      }
      const transfer = await rendererCall(callHost, tool.name, args);
      const data = await readMedia(callHost, transfer, signal);
      if (input.estimate) return data;
      const { job, image } = data;
      if (typeof job?.id !== "string" || !isLocalJobId(job.id) ||
          (tool.name === "job" && job.id !== input.id) || !Array.isArray(job.assets) ||
          job.assets.length > 1 || job.assets.some((file: Record<string, unknown> | null) => !file ||
            file.url !== undefined || file.bytes !== undefined ||
            typeof file.path !== "string" || !file.path.startsWith("/") || !file.path.endsWith(".mask") ||
            typeof file.src !== "string" || !file.src.startsWith("masks/") ||
            !file.src.endsWith(".mask") || /[:\\\0]/.test(file.src) ||
            file.src.split("/").some((part) => !part || part === "." || part === ".."))) {
        throw new Error("Invalid local model job.");
      }
      if (job.details && typeof job.details === "object") delete job.details.image;
      if (image !== undefined) {
        try {
          const file = decodePng(decodeMedia(), image);
          if (!/^local-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.id)) {
            throw new Error("Invalid preview job id.");
          }
          const digest = createHash("sha256").update(file).digest("hex");
          const cached = previews.get(job.id);
          if (cached?.digest === digest &&
              await previewIdentity(cached.dir, true) === cached.parent &&
              await previewIdentity(cached.path) === cached.stamp) {
            job.details = { ...job.details, image: cached.path };
          } else {
            if (cached) await removePreview(job.id);
            if (previews.size >= previewLimit) await removePreview(previews.keys().next().value!);
            outputDir = await mkdtemp(join(tmpdir(), "orbital-dapi-"));
            const path = join(outputDir, "preview.png");
            await writeFile(path, file, { flag: "wx", mode: 0o600 });
            const [parent, stamp] = await Promise.all([previewIdentity(outputDir, true), previewIdentity(path)]);
            if (!parent || !stamp) throw new Error("The preview file changed while saving.");
            savedPreview = [job.id, { dir: outputDir, path, parent, stamp, digest }];
            job.details = { ...job.details, image: path };
          }
        } catch (error) {
          if (!job.assets.length) throw error;
          if (outputDir) await rm(outputDir, { recursive: true, force: true });
          outputDir = undefined;
        }
      }
      return { job, saveTo: null };
    }
    if (tool.name === "export") {
      if ((args as { path?: string }).path !== undefined) {
        throw new DapiError("unsupported", "Tauri DAPI exports use a private temporary directory.");
      }
      const transfer = await rendererCall(callHost, tool.name, args);
      const { bytes, ...info } = await readMedia(callHost, transfer, signal);
      const file = decodeMedia()(bytes);
      const format = info.config?.format;
      const valid = (format === "mp4" || format === "mov") ? file.toString("ascii", 4, 8) === "ftyp"
        : format === "webm" ? file.subarray(0, 4).equals(Buffer.from("1a45dfa3", "hex"))
        : format === "ogg" && file.toString("ascii", 0, 4) === "OggS";
      if (!valid || info.size !== file.length) throw new Error("Invalid export media.");
      outputDir = await mkdtemp(join(tmpdir(), "orbital-dapi-"));
      const path = join(outputDir, `export.${format}`);
      await writeFile(path, file, { flag: "wx", mode: 0o600 });
      return { ...info, path };
    }
    if (tool.name === "screenshot") {
      if (input.output !== undefined) throw new DapiError("unsupported", "Tauri screenshots use a private temporary directory.");
      const transfer = await rendererCall(callHost, tool.name, args);
      const data = await readMedia(callHost, transfer, signal);
      const png = decodePng(decodeMedia(), data?.png);
      if (png.length < 33 || png.readUInt32BE(8) !== 13 || png.toString("ascii", 12, 16) !== "IHDR") {
        throw new Error("Invalid screenshot PNG.");
      }
      const width = png.readUInt32BE(16);
      const height = png.readUInt32BE(20);
      if (width === 0 || height === 0 || width * height > 8_000_000) {
        throw new Error("Invalid screenshot dimensions.");
      }
      outputDir = await mkdtemp(join(tmpdir(), "orbital-dapi-"));
      input.output = outputDir;
      return { png, width, height };
    }
    if (mediaTools.has(tool.name)) {
      const input = args as { output?: string };
      if (input.output !== undefined) throw new DapiError("unsupported", "Tauri previews use a private temporary directory.");
      const transfer = await rendererCall(callHost, tool.name, args);
      const frames = tool.name === "capture" || tool.name === "grab";
      const media = decodePreview(await readMedia(callHost, transfer, signal), frames);
      outputDir = await mkdtemp(join(tmpdir(), "orbital-dapi-"));
      // The shared presenter writes only inside the private directory.
      input.output = frames ? outputDir : join(outputDir, "preview.png");
      return media;
    }
    if (tool.name !== "window" && !rendererTools.has(tool.name)) {
      throw new DapiError("unsupported", "This tool is unavailable on the Tauri host.");
    }
    return rendererCall(callHost, tool.name, args);
  });
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  try {
    const response = await transport.handleRequest(new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify(params.body),
    }));
    const body = response.status === 202 ? null : await response.json();
    if (rpc?.method === "tools/list") {
      const entry = body?.result?.tools?.find(({ name }: { name: string }) => name === "report");
      if (entry) entry.description = "File a public GitHub issue immediately in ngominhtrungcmag/editor using GitHub CLI. Only the supplied text and basic app environment are included. Set logs to 0 or omit it.";
    }
    if (outputDir && body?.result && !body.result.isError && Buffer.byteLength(JSON.stringify(body)) >= maxResponse) {
      body.result.content = body.result.content.filter((item: { type: string }) => item.type !== "image");
    }
    if (rpc?.method === "tools/call" && Buffer.byteLength(JSON.stringify(body)) >= maxResponse) {
      const result = toErrorResult(new Error("The tool result exceeds the 48 KiB response limit."));
      return { status: response.status, body: { jsonrpc: "2.0", id: rpc?.id ?? null, result } };
    }
    succeeded = !!body?.result && !body.result.isError;
    return { status: response.status, body };
  } finally {
    await server.close();
    if (savedPreview && succeeded) previews.set(...savedPreview);
    if (outputDir && !succeeded) await rm(outputDir, { recursive: true, force: true });
  }
}
