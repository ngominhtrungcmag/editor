/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DapiError, byokCatalog } from "@orbital/dapi";
import { createProviderRegistry } from "@orbital/ai-providers";
import { socketTransport } from "../../../cli/src/byok-client";
import { DapiServer } from "../dapi/server";
import { MAIN_CHANNELS } from "../main-channels";
import { ByokGateway } from "./gateway";
import { registerByokIpc } from "./ipc";
import { KEY, falMedia, falUrls, googleOk, png, wav } from "./fixtures";

import type { FetchLike } from "@orbital/ai-providers";
import type { ByokImportRequest, ByokJobView, ByokProvider, ByokTarget } from "@orbital/dapi";
import type { ByokSource } from "./gateway";

vi.mock("electron", () => ({ ipcMain: { on: vi.fn() }, app: {}, shell: {}, BrowserWindow: class {}, clipboard: {}, dialog: {} }));

const APP = "app://diffusion/index.html";
const A = "/projects/a";
const B = "/projects/b";
const speech = { provider: "google", model: byokCatalog.google.models[0].id, prompt: "Hello" };
const drawing = { provider: "fal", model: byokCatalog.fal.models[0].id, prompt: "A tree", outputFormat: "png" };
const UNKNOWN = "byok:00000000-0000-4000-8000-000000000000";

type Reply = { isError?: boolean; content: unknown; structuredContent?: any };
type Spy = { mock: { calls: unknown[][] }; mockRestore(): void };

// Test state, rebuilt per test.
let temp: string;
let server: DapiServer;
let gateway: ByokGateway;
let fetcher: ReturnType<typeof vi.fn<FetchLike>>;
let aiSource: "cloud" | "byok" = "byok";
let credential: ReturnType<typeof vi.fn<(provider: ByokProvider, source: ByokSource) => Promise<string | null>>>;
let render: ReturnType<typeof vi.fn>;
let open: string | null;
let target: ByokTarget;
let agentOptIn: boolean;
let imports: ByokImportRequest[];
let stored: string[];
let spies: Spy[];
let clients: Client[];
let handlers: Map<string, (request: unknown, event: unknown) => unknown>;
let event: { sender: unknown; senderFrame: unknown };

const replacer = (_key: string, value: unknown) =>
  value instanceof Uint8Array ? "<bytes>" : value instanceof Error ? { message: value.message, stack: value.stack } : value;

// The key must not reach any result, error, import payload or console call.
function expectNoKey(...values: unknown[]): void {
  expect(JSON.stringify(values, replacer)).not.toContain(KEY);
  for (const spy of spies) expect(JSON.stringify(spy.mock.calls, replacer)).not.toContain(KEY);
}

function makeGateway(): ByokGateway {
  return new ByokGateway({
    registry: createProviderRegistry({ fetch: fetcher, timeoutMs: 50 }),
    credential,
    importOutputs: async (request) => {
      imports.push(request);
      if (request.projectDir !== open) {
        throw new DapiError("no-project", `The result belongs to the project at ${request.projectDir}; reopen it to receive the files.`);
      }
      stored.push(request.projectDir);
      return request.files.map((file) => ({ filename: file.filename, path: `${request.projectDir}/assets/${file.filename}`, src: `assets/${file.filename}` }));
    },
  });
}

beforeEach(async () => {
  temp = await mkdtemp(join(process.platform === "darwin" ? "/private/tmp" : "/tmp", "dapi-byok-e2e-"));
  spies = ["log", "info", "warn", "error", "debug"].map((level) => vi.spyOn(console, level as "log").mockImplementation(() => {}));
  fetcher = vi.fn<FetchLike>();
  credential = vi.fn(async (_provider: ByokProvider, source: ByokSource) => (source === "desktop" || agentOptIn ? KEY : null));
  open = A;
  target = { kind: "library", projectDir: A, path: null };
  agentOptIn = true;
  imports = [];
  stored = [];
  clients = [];
  aiSource = "byok";
  gateway = makeGateway();
  server = new DapiServer({
    version: "0",
    logs: () => [],
    docsDir: null,
    production: null as never,
    notes: null as never,
    window: { activity: () => () => {}, projectAround: () => null } as never,
    byok: gateway,
    aiSource: () => aiSource,
    socketRoot: temp,
  });
  render = vi.fn(async (tool: string) =>
    tool === "byok_target" ? target : { job: { id: "cloud-1", status: "queued", assets: [] }, saveTo: null },
  );
  (server as unknown as { renderer: { call: unknown } }).renderer.call = render;
  await (server as unknown as { startSocket(): Promise<void> }).startSocket();

  // The desktop UI's IPC, on a trusted frame of the app.
  handlers = new Map();
  const frame = { url: APP };
  const contents = { mainFrame: frame };
  event = { sender: contents, senderFrame: frame };
  registerByokIpc(
    { handle: (channel: string, fn: (request: unknown, event: unknown) => unknown) => handlers.set(channel, fn) } as unknown as Parameters<typeof registerByokIpc>[0],
    gateway,
    () => contents as never,
    APP,
  );
});

afterEach(async () => {
  await Promise.all(clients.map((client) => client.close()));
  await (server as unknown as { socket: { stop(): Promise<void> } | null }).socket?.stop();
  for (const spy of spies) spy.mockRestore();
  await rm(temp, { recursive: true });
});

function socketPath(): string {
  return (server as unknown as { socket: { socketPath: string } }).socket.socketPath;
}

async function cli(): Promise<Client> {
  const client = new Client({ name: "diffusion", version: "0" });
  await client.connect(socketTransport(socketPath()));
  clients.push(client);
  return client;
}

async function tcp(): Promise<Client> {
  const session = (server as unknown as { createSession(t: string): { connect(t: unknown): Promise<void> } }).createSession("tcp");
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await session.connect(serverSide);
  const client = new Client({ name: "legacy", version: "0" });
  await client.connect(clientSide);
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<Reply> {
  return (await client.callTool({ name, arguments: args })) as unknown as Reply;
}

const text = (reply: Reply) => JSON.stringify(reply.content);
const desktop = (channel: string, request: unknown) => handlers.get(channel)!(request, event) as Promise<ByokJobView>;
const renderCalls = () => render.mock.calls.map(([tool]) => tool);

function falDone() {
  fetcher.mockResolvedValueOnce(Response.json({ status: "COMPLETED" }));
  fetcher.mockResolvedValueOnce(Response.json({ images: [{ url: falMedia, content_type: "image/png" }] }));
  fetcher.mockResolvedValueOnce(new Response(Uint8Array.from(png)));
}

describe("Desktop BYOK over IPC", () => {
  it.each([
    { model: "eleven_multilingual_v2", prompt: "Hello", filename: "speech.mp3" },
    { model: "music_v1", prompt: "Soft piano", duration: 3, filename: "music.mp3" },
    { model: "eleven_text_to_sound_v3", prompt: "Bell", duration: 1, filename: "sound-effect.mp3" },
    { model: "eleven_text_to_sound_v2", prompt: "Bell", duration: 1, filename: "sound-effect.mp3" },
  ])("imports $model once into the bound library without agent access", async ({ filename, ...input }) => {
    agentOptIn = false;
    const mp3 = Uint8Array.from([0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfb]);
    fetcher.mockResolvedValueOnce(new Response(mp3));
    const job = await desktop(MAIN_CHANNELS.BYOK_GENERATE, { provider: "elevenlabs", input, target });
    expect(job).toMatchObject({
      status: "succeeded", provider: "elevenlabs", model: input.model, cost: "unavailable",
      assets: [{ filename, path: `${A}/assets/${filename}` }],
    });
    const refreshed = await desktop(MAIN_CHANNELS.BYOK_JOB, { id: job.id });
    expect(refreshed.assets).toEqual(job.assets);
    expect(stored).toEqual([A]);
    expect(imports).toMatchObject([{
      jobId: job.id, projectDir: A, provider: "elevenlabs", files: [{ filename, mediaType: "audio/mpeg", bytes: mp3 }],
    }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expectNoKey(job, refreshed, imports);
  });
});

describe("BYOK over the private socket, end to end", () => {
  it("generates Google speech, succeeded with cost unavailable, imported into the bound project", async () => {
    fetcher.mockResolvedValueOnce(googleOk());
    const client = await cli();
    const reply = await call(client, "generate", speech);
    expect(reply.isError).toBeFalsy();
    expect(reply.structuredContent).toMatchObject({
      id: expect.stringMatching(/^byok:/),
      status: "succeeded",
      provider: "google",
      cost: "unavailable",
      assets: [{ filename: "speech.wav", path: `${A}/assets/speech.wav`, src: "assets/speech.wav" }],
    });
    expect(imports).toHaveLength(1);
    expect(imports[0]).toMatchObject({ projectDir: A, path: null, provider: "google", files: [{ filename: "speech.wav", mediaType: "audio/wav" }] });
    expect(Buffer.from(imports[0]!.files[0]!.bytes)).toEqual(wav);
    expect(renderCalls()).toEqual(["byok_target"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expectNoKey(reply, imports);
  });

  it("queues a fal image, polls it to running and then succeeded with the image imported", async () => {
    fetcher.mockResolvedValueOnce(Response.json(falUrls));
    const client = await cli();
    const queued = await call(client, "generate", drawing);
    const id: string = queued.structuredContent!.id;
    expect(queued.structuredContent).toMatchObject({ status: "queued", provider: "fal", assets: [] });
    expect(imports).toHaveLength(0);

    fetcher.mockResolvedValueOnce(Response.json({ status: "IN_PROGRESS" }));
    const running = await call(client, "job", { id });
    expect(running.structuredContent).toMatchObject({ id, status: "running" });

    falDone();
    const done = await call(client, "job", { id });
    expect(done.structuredContent).toMatchObject({ id, status: "succeeded", assets: [{ filename: "image.png", path: `${A}/assets/image.png` }] });
    expect(imports).toHaveLength(1);
    expect(imports[0]).toMatchObject({ jobId: id, projectDir: A, files: [{ filename: "image.png", mediaType: "image/png" }] });
    expect(Buffer.from(imports[0]!.files[0]!.bytes)).toEqual(png);
    expect(fetcher).toHaveBeenCalledTimes(5); // submit, two status polls, result, media
    expect(renderCalls()).toEqual(["byok_target"]);
    expectNoKey(queued, running, done, imports);
  });

  it.each([
    ["estimate", { estimate: true }],
    ["maxCredits", { maxCredits: 5 }],
  ])("refuses %s before any provider, renderer or import call", async (_name, flag) => {
    const client = await cli();
    const reply = await call(client, "generate", { ...speech, ...flag });
    expect(reply.isError).toBe(true);
    expect(text(reply)).toMatch(/Cloud option/);
    expect(fetcher).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    expect(imports).toHaveLength(0);
    expectNoKey(reply);
  });

  it("refuses the socket while agent access is off, and the same provider works for the desktop over IPC", async () => {
    agentOptIn = false;
    const client = await cli();
    const refused = await call(client, "generate", speech);
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/agent access/);
    expect(credential).toHaveBeenCalledWith("google", "local-agent");
    expect(fetcher).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled(); // no target asked before the key check
    expect(imports).toHaveLength(0);
    expectNoKey(refused);

    fetcher.mockResolvedValueOnce(googleOk());
    const made = await desktop(MAIN_CHANNELS.BYOK_GENERATE, {
      provider: "google",
      input: { model: speech.model, prompt: "Hello" },
      target: { kind: "library", projectDir: A, path: null },
    });
    expect(made).toMatchObject({ status: "succeeded", provider: "google", assets: [{ filename: "speech.wav" }] });
    expect(credential).toHaveBeenLastCalledWith("google", "desktop");
    expect(imports.at(-1)).toMatchObject({ projectDir: A });
    expectNoKey(made, imports);
  });

  it("does not show a desktop-submitted job to the socket: not-found, while the desktop still polls it", async () => {
    fetcher.mockResolvedValueOnce(googleOk());
    const made = await desktop(MAIN_CHANNELS.BYOK_GENERATE, {
      provider: "google",
      input: { model: speech.model, prompt: "Hello" },
      target: { kind: "library", projectDir: A, path: null },
    });
    const client = await cli();
    const reply = await call(client, "job", { id: made.id });
    expect(reply.isError).toBe(true);
    expect(text(reply)).toMatch(/not found or expired/);
    expect(renderCalls()).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(imports).toHaveLength(1);
    expect(await desktop(MAIN_CHANNELS.BYOK_JOB, { id: made.id })).toMatchObject({ id: made.id, status: "succeeded" });
    expectNoKey(reply);
  });

  it("holds the files while another project is open, then imports them into the original project only", async () => {
    open = B;
    fetcher.mockResolvedValueOnce(googleOk());
    const client = await cli();
    const made = await call(client, "generate", speech);
    const id: string = made.structuredContent!.id;
    expect(made.structuredContent).toMatchObject({ status: "succeeded", pendingProject: A, assets: [] });

    const waiting = await call(client, "job", { id });
    expect(waiting.structuredContent).toMatchObject({ id, status: "succeeded", pendingProject: A, assets: [] });
    expect(stored).toEqual([]);

    open = A;
    const reopened = await call(client, "job", { id });
    expect(reopened.structuredContent!.pendingProject).toBeUndefined();
    expect(reopened.structuredContent).toMatchObject({ status: "succeeded", assets: [{ filename: "speech.wav", path: `${A}/assets/speech.wav` }] });

    const again = await call(client, "job", { id });
    expect(again.structuredContent).toMatchObject({ assets: [{ path: `${A}/assets/speech.wav` }] });
    expect(imports.map((request) => request.projectDir)).toEqual([A, A, A]);
    expect(stored).toEqual([A]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expectNoKey(made, waiting, reopened, imports);
  });

  it("answers an unknown id, or one from before a restart, as not-found with no provider, renderer or import call", async () => {
    const client = await cli();
    const unknown = await call(client, "job", { id: UNKNOWN });
    expect(unknown.isError).toBe(true);
    expect(text(unknown)).toMatch(/not found or expired/);

    fetcher.mockResolvedValueOnce(googleOk());
    const made = await call(client, "generate", speech);
    // A restart leaves the app with a fresh gateway that knows none of the old ids.
    (server as unknown as { deps: { byok: ByokGateway } }).deps.byok = makeGateway();
    const gone = await call(client, "job", { id: made.structuredContent!.id });
    expect(gone.isError).toBe(true);
    expect(text(gone)).toMatch(/not found or expired/);
    expect(renderCalls()).toEqual(["byok_target"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(imports).toHaveLength(1);
    expectNoKey(unknown, gone);
  });

  it("refuses BYOK on the legacy TCP session while a Cloud tool still forwards to the renderer", async () => {
    aiSource = "cloud"; // TCP never runs BYOK, in either mode
    const submit = vi.spyOn(gateway, "submit");
    const poll = vi.spyOn(gateway, "job");
    const client = await tcp();
    for (const args of [{ name: "generate", arguments: speech }, { name: "job", arguments: { id: UNKNOWN } }]) {
      const reply = await client.callTool(args);
      expect(reply.isError).toBe(true);
      expect(JSON.stringify(reply.content)).toMatch(/never runs BYOK/);
    }
    expect(submit).not.toHaveBeenCalled();
    expect(poll).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();

    const cloud = await client.callTool({ name: "generate", arguments: { model: "gemini-3.8-flash-tts", prompt: "x" } });
    expect(cloud.isError).toBeFalsy();
    await client.callTool({ name: "job", arguments: { id: "cloud-1" } });
    expect(renderCalls()).toEqual(["generate", "job"]);
  });
});
