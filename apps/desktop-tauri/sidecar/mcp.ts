/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { DapiError, isByokJobId, isLocalJobId, isLocalModel } from "@diffusionstudio/dapi";
import { serveCatalog } from "../../desktop/src/dapi/tools-session";

type CallHost = (method: string, params: unknown) => Promise<unknown>;

const rendererTools = new Set(["context", "check", "fonts", "probe", "open", "logs"]);
const mediaTools = new Set(["capture", "grab", "filmstrip", "waveform"]);
const mediaChunk = 8192;
const mediaBytes = 4 * 1024 * 1024;
const pngMagic = Buffer.from("89504e470d0a1a0a", "hex");

async function rendererCall(callHost: CallHost, tool: string, args: unknown) {
  const reply = await callHost("dapi:call", { tool, args }) as
    { ok: true; data: unknown } | { ok: false; error: { message: string } };
  if (!reply.ok) throw new Error(reply.error.message);
  return reply.data;
}

async function readMedia(callHost: CallHost, transfer: unknown, signal: AbortSignal) {
  const { id, size } = transfer as { id: string; size: number };
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) ||
      !Number.isSafeInteger(size) || size <= 0 || size > Math.ceil(mediaBytes / 3) * 4 + 8192) {
    throw new Error("Invalid preview transfer.");
  }
  const chunks: string[] = [];
  for (let offset = 0; offset < size; offset += mediaChunk) {
    signal.throwIfAborted();
    const chunk = await rendererCall(callHost, "media:read", { id, offset });
    if (typeof chunk !== "string" || chunk.length !== Math.min(mediaChunk, size - offset)) {
      throw new Error("Invalid preview chunk.");
    }
    chunks.push(chunk);
  }
  return JSON.parse(chunks.join(""));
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

export async function mcpRequest(params: { body: unknown; version: string }, callHost: CallHost) {
  const server = new McpServer({ name: "diffusion", title: "Orbital Studio", version: params.version });
  let outputDir: string | undefined;
  let succeeded = false;
  serveCatalog(server, async (tool, args, signal) => {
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
      if (typeof job?.id !== "string" || !isLocalJobId(job.id) || !Array.isArray(job.assets) ||
          job.assets.length > 1 || job.assets.some((file: Record<string, unknown> | null) => !file ||
            file.url !== undefined || file.bytes !== undefined ||
            typeof file.path !== "string" || !file.path.startsWith("/") || !file.path.endsWith(".mask") ||
            typeof file.src !== "string" || !file.src.startsWith("masks/") ||
            !file.src.endsWith(".mask") || /[:\\\0]/.test(file.src) ||
            file.src.split("/").some((part) => !part || part === "." || part === ".."))) {
        throw new Error("Invalid local model job.");
      }
      if (image !== undefined) {
        const file = decodePng(decodeMedia(), image);
        outputDir = await mkdtemp(join(tmpdir(), "orbital-dapi-"));
        const path = join(outputDir, "preview.png");
        await writeFile(path, file, { flag: "wx", mode: 0o600 });
        job.details = { ...job.details, image: path };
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
    if (outputDir && body?.result && !body.result.isError) {
      if (Buffer.byteLength(JSON.stringify(body)) > 48 * 1024) {
        body.result.content = body.result.content.filter((item: { type: string }) => item.type !== "image");
      }
      succeeded = Buffer.byteLength(JSON.stringify(body)) <= 48 * 1024;
      if (!succeeded) throw new Error("The preview result exceeds the frame limit.");
    }
    return { status: response.status, body };
  } finally {
    await server.close();
    if (outputDir && !succeeded) await rm(outputDir, { recursive: true, force: true });
  }
}
