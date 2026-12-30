/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { byokCatalog } from "@orbital/dapi";
import { createProviderRegistry } from "@orbital/ai-providers";
import { ByokGateway } from "../ai-providers/gateway";
import { KEY, falUrls, googleOk, png, wav } from "../ai-providers/fixtures";
import { NoteStore } from "./notes";
import { DapiServer } from "./server";

import type { FetchLike } from "@orbital/ai-providers";

vi.mock("electron", () => ({ ipcMain: { on: vi.fn() }, app: {}, shell: {}, BrowserWindow: class {}, clipboard: {}, dialog: {} }));

const secureStorage = vi.hoisted(() => vi.fn(() => true));
vi.mock("../credentials", () => ({ credentialVault: () => ({ storageAvailable: secureStorage }) }));

const speech = { model: byokCatalog.google.models[0].id, prompt: "Hello", provider: "google" };
let temp: string;
let server: DapiServer;
let render: ReturnType<typeof vi.fn>;
let gateway: ByokGateway;
let source: "cloud" | "byok" | "voicestudio-local" = "cloud";
let fetcher: ReturnType<typeof vi.fn<FetchLike>>;

beforeEach(async () => {
  temp = await mkdtemp(join(process.platform === "darwin" ? "/private/tmp" : "/tmp", "dapi-byok-srv-"));
  source = "cloud";
  fetcher = vi.fn<FetchLike>();
  gateway = new ByokGateway({
    registry: createProviderRegistry({ fetch: fetcher, timeoutMs: 50 }),
    credential: async () => KEY,
    importOutputs: vi.fn(),
  });
  server = new DapiServer({
    version: "0",
    logs: () => [],
    docsDir: null,
    production: null as never,
    notes: new NoteStore(join(temp, "notes.sqlite")),
    window: { activity: () => () => {} } as never,
    byok: gateway,
    aiSource: () => source,
    socketRoot: temp,
  });
  render = vi.fn(async (tool: string) =>
    tool === "byok_target" ? { kind: "disk", path: join(temp, "out", "voice.wav") } : { job: { id: "cloud-1", status: "queued", assets: [] }, saveTo: null },
  );
  (server as unknown as { renderer: { call: unknown } }).renderer.call = render;
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await (server as unknown as { socket: { stop(): Promise<void> } | null }).socket?.stop();
  await rm(temp, { recursive: true });
});

async function tcpClient(): Promise<Client> {
  const session = (server as unknown as { createSession(t: string): { connect(t: unknown): Promise<void> } }).createSession("tcp");
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await session.connect(serverSide);
  const client = new Client({ name: "t", version: "0" });
  await client.connect(clientSide);
  return client;
}

describe("BYOK on the local TCP endpoint", () => {
  it("serves shared notes to any session, in BYOK mode too", async () => {
    source = "byok";
    const [writer, reader] = [await tcpClient(), await tcpClient()];
    await writer.callTool({ name: "notes", arguments: { operation: "save", dir: temp, key: "k", text: "camera rig" } });
    const found = await reader.callTool({ name: "notes", arguments: { operation: "find", dir: temp, query: "camera" } });
    expect(found.structuredContent).toMatchObject({ notes: [{ key: "k", text: "camera rig" }] });
    expect((await writer.callTool({ name: "notes", arguments: { operation: "save", dir: temp } })).isError).toBe(true);
  });

  it("reports the configured channel-specific MCP URL", () => {
    const beta = new DapiServer({
      version: "0",
      logs: () => [],
      docsDir: null,
      production: null as never,
    notes: null as never,
    window: { activity: () => () => {} } as never,
      byok: gateway,
      mcpPort: 3275,
    });
    expect(beta.url).toBe("http://127.0.0.1:3275/mcp");
  });

  it("refuses generate and job with no gateway or renderer call, while Cloud tools still forward", async () => {
    const submit = vi.spyOn(gateway, "submit");
    const poll = vi.spyOn(gateway, "job");
    const client = await tcpClient();
    for (const call of [
      { name: "logs", arguments: { byok: true } },
      { name: "generate", arguments: speech },
      { name: "job", arguments: { id: "byok:00000000-0000-4000-8000-000000000000" } },
    ]) {
      const result = await client.callTool(call);
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("never runs BYOK");
    }
    expect(submit).not.toHaveBeenCalled();
    expect(poll).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();

    await client.callTool({ name: "generate", arguments: { model: "gemini-3.8-flash-tts", prompt: "x" } });
    await client.callTool({ name: "job", arguments: { id: "cloud-1" } });
    expect(render.mock.calls.map(([tool]) => tool)).toEqual(["generate", "job"]);
  });
});

function rpc(socket: string, body: object, session?: string): Promise<{ session?: string; json: any }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: socket,
        path: "/mcp",
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session } : {}) },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => {
          const data = text.split("\n").find((line) => line.startsWith("data: "));
          resolve({ session: res.headers["mcp-session-id"] as string | undefined, json: data ? JSON.parse(data.slice(6)) : text ? JSON.parse(text) : null });
        });
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

describe("BYOK on the private socket", () => {
  it("keeps the Linux socket closed without secure credential storage", async () => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: "linux" } }));
    secureStorage.mockReturnValueOnce(false);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await (server as unknown as { startSocket(): Promise<void> }).startSocket();
    expect(server.byokSocketListening).toBe(false);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("secure credential storage"));
  });

  it.each(["darwin", "linux"])("answers a generate end to end on %s, writing the speech to the requested file", async (platform) => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
    source = "byok";
    await (server as unknown as { startSocket(): Promise<void> }).startSocket();
    const socket = (server as unknown as { socket: { socketPath: string } }).socket.socketPath;
    const init = await rpc(socket, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    });
    expect(init.session).toBeDefined();
    await rpc(socket, { jsonrpc: "2.0", method: "notifications/initialized" }, init.session);

    fetcher.mockResolvedValueOnce(googleOk());
    const call = await rpc(socket, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "generate", arguments: speech } }, init.session);
    const job = call.json.result.structuredContent;
    expect(call.json.result.isError).toBeUndefined();
    expect(job).toMatchObject({ status: "succeeded", provider: "google", cost: "unavailable", assets: [{ filename: "speech.wav", path: join(temp, "out", "voice.wav") }] });
    expect(job.id).toMatch(/^byok:/);
    expect(Buffer.from(await readFile(join(temp, "out", "voice.wav")))).toEqual(wav);
    expect(render.mock.calls.map(([tool]) => tool)).toEqual(["byok_target"]);
    expect(JSON.stringify(call.json)).not.toContain(KEY);

    const diagnostics = await rpc(socket, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "logs", arguments: { byok: true } } }, init.session);
    expect(diagnostics.json.result.structuredContent).toEqual({ entries: [], diagnostics: gateway.diagnostics("local-agent") });
    expect(gateway.diagnostics("local-agent")).toHaveLength(1);

    // The id is still known: polling it never reaches the renderer.
    const poll = await rpc(socket, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "job", arguments: { id: job.id } } }, init.session);
    expect(poll.json.result.structuredContent).toMatchObject({ id: job.id, status: "succeeded", assets: [{ path: join(temp, "out", "voice.wav") }] });
    expect(render).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("AI source refusal matrix", () => {
  const cloudCalls = [
    { name: "generate", arguments: { model: "gemini-3.8-flash-tts", prompt: "x" } },
    { name: "job", arguments: { id: "cloud-1" } },
    { name: "transcribe", arguments: { path: "/tmp/a.wav" } },
    { name: "listen", arguments: { path: "/tmp/a.wav" } },
  ];
  const BYOK_TEXT = "AI source is BYOK (your own keys)";
  const CLOUD_TEXT = "AI source is Diffusion Studio Cloud";

  async function session(transport: "tcp" | "socket"): Promise<Client> {
    const created = (server as unknown as { createSession(t: string): { connect(t: unknown): Promise<void> } }).createSession(transport);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await created.connect(serverSide);
    const client = new Client({ name: "t", version: "0" });
    await client.connect(clientSide);
    return client;
  }

  it.each(["tcp", "socket"] as const)("BYOK mode refuses every Cloud tool on %s before any renderer or network use", async (transport) => {
    source = "byok";
    const client = await session(transport);
    for (const call of cloudCalls) {
      const result = await client.callTool(call);
      expect(result.isError, call.name).toBe(true);
      expect(JSON.stringify(result.content)).toContain(BYOK_TEXT);
    }
    expect(render).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("BYOK mode still lets a local on-device model through, and keeps TCP free of BYOK", async () => {
    source = "byok";
    const client = await session("tcp");
    await client.callTool({ name: "generate", arguments: { model: "sam-2.1", prompt: "x" } });
    await client.callTool({ name: "job", arguments: { id: "local-1" } });
    expect(render.mock.calls.map(([tool]) => tool)).toEqual(["generate", "job"]);
    const result = await client.callTool({ name: "generate", arguments: speech });
    expect(JSON.stringify(result.content)).toContain("never runs BYOK");
  });

  it("embedded local source allows transcription and semantic_listen without Cloud", async () => {
    source = "voicestudio-local";
    const client = await session("tcp");
    await client.callTool({ name: "transcribe", arguments: { path: "/tmp/a.wav" } });
    await client.callTool({ name: "semantic_listen", arguments: { path: "/tmp/a.wav", question: "What is said?", provider: "local-llm" } });
    expect(render.mock.calls.map(([tool]) => tool)).toEqual(["transcribe", "semantic_listen"]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(["tcp", "socket"] as const)("uses the Local speech toggle in the BYOK catalog and on %s calls", async (transport) => {
    source = "byok";
    let localSpeech = false;
    const deps = (server as unknown as { deps: { localSpeech: () => boolean; byokTranscribe: () => Promise<boolean> } }).deps;
    deps.localSpeech = () => localSpeech;
    deps.byokTranscribe = vi.fn(async () => false);
    const client = await session(transport);
    const transcribe = cloudCalls[2]!;
    const semanticListen = { name: "semantic_listen", arguments: {
      path: "/tmp/a.wav", question: "What is said?", source: "voicestudio-local", provider: "local-llm",
    } };
    const names = async () => (await client.listTools()).tools.map(({ name }) => name);
    expect(await names()).not.toContain("transcribe");
    expect((await client.callTool(semanticListen)).isError).toBe(true);
    expect(render).not.toHaveBeenCalled();
    vi.mocked(deps.byokTranscribe).mockClear();

    localSpeech = true;
    expect(await names()).toEqual(expect.arrayContaining(["transcribe", "semantic_listen"]));
    await client.callTool(transcribe);
    await client.callTool(semanticListen);
    expect(render.mock.calls.map(([tool]) => tool)).toEqual(["transcribe", "semantic_listen"]);
    expect(deps.byokTranscribe).not.toHaveBeenCalled();
    expect((await client.callTool(cloudCalls[0]!)).isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("leaves Cloud listen alone in Cloud mode when Local speech is on: the setting covers transcription only", async () => {
    (server as unknown as { deps: { localSpeech: () => boolean } }).deps.localSpeech = () => true;
    const client = await session("tcp");
    expect((await client.listTools()).tools.map(({ name }) => name)).toContain("listen");
    render.mockResolvedValueOnce({ result: "music" });
    expect((await client.callTool(cloudCalls[3]!)).isError).toBeFalsy();
    expect(render.mock.calls.map(([tool]) => tool)).toEqual(["listen"]);
  });

  it("Cloud mode refuses BYOK on the socket and still forwards Cloud calls", async () => {
    const client = await session("socket");
    for (const call of [{ name: "generate", arguments: speech }, { name: "job", arguments: { id: "byok:00000000-0000-4000-8000-000000000000" } }]) {
      const result = await client.callTool(call);
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain(CLOUD_TEXT);
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    await client.callTool(cloudCalls[0]!);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("reads the mode at call time, not when the session opened", async () => {
    const client = await session("socket");
    source = "byok";
    expect(JSON.stringify((await client.callTool(cloudCalls[0]!)).content)).toContain(BYOK_TEXT);
  });

  it("filters the catalog by mode", async () => {
    const client = await session("socket");
    const generate = async () => (await client.listTools()).tools.find((tool) => tool.name === "generate")!;
    expect(Object.keys((await generate()).inputSchema.properties!)).not.toContain("provider");
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["transcribe", "listen"]));
    source = "byok";
    expect(Object.keys((await generate()).inputSchema.properties!)).toContain("provider");
    expect((await client.listTools()).tools.map((tool) => tool.name)).not.toEqual(expect.arrayContaining(["transcribe"]));
    expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain("listen");
  });

  it.each(["tcp", "socket"] as const)("transcribe in BYOK mode: allowed only with Apple on and transcription available, on %s; listen stays refused", async (transport) => {
    let available = false;
    (server as unknown as { deps: { byokTranscribe: () => Promise<boolean> } }).deps.byokTranscribe = async () => available;
    const names = async (client: Client) => (await client.listTools()).tools.map((tool) => tool.name);
    const client = await session(transport);
    const transcribe = { name: "transcribe", arguments: { path: "/tmp/a.wav" } };

    source = "byok";
    expect(JSON.stringify((await client.callTool(transcribe)).content)).toContain(BYOK_TEXT);
    expect(await names(client)).not.toContain("transcribe");
    expect(render).not.toHaveBeenCalled();

    available = true;
    await client.callTool(transcribe);
    expect(render.mock.calls.map(([tool]) => tool)).toEqual(["transcribe"]);
    expect(await names(client)).toContain("transcribe");
    expect(JSON.stringify((await client.callTool({ name: "listen", arguments: { path: "/tmp/a.wav" } })).content)).toContain(BYOK_TEXT);
    expect(await names(client)).not.toContain("listen");

    source = "cloud"; // Cloud mode is unaffected by Apple
    available = false;
    await client.callTool(transcribe);
    expect(render).toHaveBeenCalledTimes(2);
  });
});

describe("BYOK input images on the private socket", () => {
  const edit = "fal-ai/flux-2/klein/9b/edit";
  async function socketClient(project: string): Promise<Client> {
    source = "byok";
    render.mockImplementation(async (tool: string) => (tool === "byok_target" ? { kind: "library", projectDir: project, path: null } : {}));
    const created = (server as unknown as { createSession(t: string): { connect(t: unknown): Promise<void> } }).createSession("socket");
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await created.connect(serverSide);
    const client = new Client({ name: "t", version: "0" });
    await client.connect(clientSide);
    return client;
  }

  it("reads an image inside the project folder, and refuses paths outside it before any request", async () => {
    const project = join(temp, "project");
    await mkdir(join(project, "assets"), { recursive: true });
    await writeFile(join(project, "assets", "a.png"), png);
    await writeFile(join(temp, "secret.png"), png);
    await symlink(join(temp, "secret.png"), join(project, "assets", "link.png"));
    const client = await socketClient(project);
    const call = (path: string) => client.callTool({ name: "generate", arguments: { provider: "fal", model: edit, prompt: "x", images: [{ path }] } });

    for (const path of [join(temp, "secret.png"), "../secret.png", join(project, "assets", "link.png"), join(project, "assets", "missing.png")]) {
      const result = await call(path);
      expect(result.isError, path).toBe(true);
    }
    expect(fetcher).not.toHaveBeenCalled();

    for (const path of ["assets/a.png", join(project, "assets", "a.png")]) {
      fetcher.mockResolvedValueOnce(Response.json(falUrls));
      const ok = await call(path);
      expect(ok.isError, path).toBeUndefined();
    }
    expect(JSON.parse(fetcher.mock.calls[0]![1].body as string).image_urls[0]).toBe(`data:image/png;base64,${png.toString("base64")}`);
  });

  it("refuses a file that is not a PNG, JPEG or WebP, and images for a model without them", async () => {
    const project = join(temp, "project");
    await mkdir(project, { recursive: true });
    await writeFile(join(project, "notes.txt"), "hello");
    const client = await socketClient(project);
    const text = await client.callTool({ name: "generate", arguments: { provider: "fal", model: edit, prompt: "x", images: [{ path: "notes.txt" }] } });
    expect(text.isError).toBe(true);
    const wrong = await client.callTool({ name: "generate", arguments: { provider: "google", model: speech.model, prompt: "x", images: [{ path: "notes.txt" }] } });
    expect(wrong.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
