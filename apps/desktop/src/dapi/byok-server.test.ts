/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { byokCatalog } from "@diffusionstudio/dapi";
import { createProviderRegistry } from "@diffusionstudio/ai-providers";
import { ByokGateway } from "../ai-providers/gateway";
import { KEY, googleOk, wav } from "../ai-providers/fixtures";
import { DapiServer } from "./server";

import type { FetchLike } from "@diffusionstudio/ai-providers";

vi.mock("electron", () => ({ ipcMain: { on: vi.fn() }, app: {}, shell: {}, BrowserWindow: class {}, clipboard: {}, dialog: {} }));

const speech = { model: byokCatalog.google.model.id, prompt: "Hello", provider: "google" };
let temp: string;
let server: DapiServer;
let render: ReturnType<typeof vi.fn>;
let gateway: ByokGateway;
let fetcher: ReturnType<typeof vi.fn<FetchLike>>;

beforeEach(async () => {
  temp = await mkdtemp(join(process.platform === "darwin" ? "/private/tmp" : "/tmp", "dapi-byok-srv-"));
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
    window: { hold: () => () => {} } as never,
    byok: gateway,
    socketRoot: temp,
  });
  render = vi.fn(async (tool: string) =>
    tool === "byok_target" ? { kind: "disk", path: join(temp, "out", "voice.wav") } : { job: { id: "cloud-1", status: "queued", assets: [] }, saveTo: null },
  );
  (server as unknown as { renderer: { call: unknown } }).renderer.call = render;
});

afterEach(async () => {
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
  it("refuses generate and job with no gateway or renderer call, while Cloud tools still forward", async () => {
    const submit = vi.spyOn(gateway, "submit");
    const poll = vi.spyOn(gateway, "job");
    const client = await tcpClient();
    for (const call of [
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
  it("answers a generate end to end, writing the speech to the requested file", async () => {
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

    // The id is still known: polling it never reaches the renderer.
    const poll = await rpc(socket, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "job", arguments: { id: job.id } } }, init.session);
    expect(poll.json.result.structuredContent).toMatchObject({ id: job.id, status: "succeeded", assets: [{ path: join(temp, "out", "voice.wav") }] });
    expect(render).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
