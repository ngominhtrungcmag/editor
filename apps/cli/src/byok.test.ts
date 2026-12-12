/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, realpathSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ root: "", tcpPort: 0 }));
const fsSpy = vi.hoisted(() => ({ exists: vi.fn() }));

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, existsSync: (...args: Parameters<typeof actual.existsSync>) => (fsSpy.exists(...args), actual.existsSync(...args)) };
});

vi.mock("@diffusionstudio/dapi/byok-socket", async (original) => {
  const actual = await original<typeof import("@diffusionstudio/dapi/byok-socket")>();
  return { ...actual, byokSocketPaths: () => actual.byokSocketPaths(process.platform === "darwin" ? state.root : undefined) };
});
vi.mock("@diffusionstudio/dapi", async (original) => {
  const actual = await original<typeof import("@diffusionstudio/dapi")>();
  // A getter: the test's TCP port is known only after import.
  return Object.defineProperty({ ...actual }, "MCP_URL", { get: () => `http://127.0.0.1:${state.tcpPort}/mcp`, enumerable: true });
});

import { call } from "./cli-client";
import { chooseUpstream, forwardMessage } from "./mcp-proxy";

const request = { model: "fal-ai/flux-2/klein/9b", provider: "fal", prompt: "a fox" } as const;
const received: { name?: string; arguments?: Record<string, unknown> }[] = [];
const job = { id: "byok:1", provider: "fal", model: "fal-ai/flux-2/klein/9b", status: "queued", cost: "unavailable", assets: [] };

// A minimal MCP server: initialize, then tools/call answered as an SSE stream.
function mcpHandler(): Server {
  return createHttp((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const message = body ? JSON.parse(body) : {};
      if (req.method !== "POST" || message.id === undefined) return void res.writeHead(202).end();
      if (message.method === "initialize") {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: {}, serverInfo: { name: "t", version: "1" } } }));
      }
      if (message.method === "tools/call") received.push(message.params);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": open\n\n");
      setTimeout(() => res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "{}" }], structuredContent: job } })}\n\n`), 20);
    });
  });
}

let servers: Server[] = [];
let tcpRequests = 0;

async function listen(server: Server, target: number | string): Promise<void> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(target as never, resolve));
}

beforeEach(async () => {
  state.root = realpathSync(mkdtempSync(join(tmpdir(), "byok-")));
  vi.stubEnv("XDG_RUNTIME_DIR", state.root);
  tcpRequests = 0;
  const tcp = createHttp((_req, res) => {
    tcpRequests++;
    res.writeHead(500).end();
  });
  await listen(tcp, 0);
  state.tcpPort = (tcp.address() as { port: number }).port;
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  servers = [];
  rmSync(state.root, { recursive: true, force: true });
});

function dir(mode = 0o700): string {
  const directory = join(state.root, "diffusionstudio");
  mkdirSync(directory, { mode });
  chmodSync(directory, mode);
  return directory;
}

async function secureSocket(): Promise<string> {
  const socket = join(dir(), "byok.sock");
  await listen(mcpHandler(), socket);
  chmodSync(socket, 0o600);
  return socket;
}

describe("BYOK over the private socket", () => {
  it.each(["darwin", "linux"])("generates and polls over the %s socket, streaming SSE, with no TCP request", async (platform) => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
    await secureSocket();
    expect((await chooseUpstream()).privateSocket).toBe(true);
    expect(await call("generate", request)).toMatchObject({ id: "byok:1", provider: "fal", cost: "unavailable" });
    expect(await call("job", { id: "byok:1" })).toMatchObject({ status: "queued" });
    expect(tcpRequests).toBe(0);
  });

  it.each([undefined, "", "relative", "/tmp/../tmp"])("refuses invalid Linux runtime root %s before any BYOK connection", async (root) => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: "linux" } }));
    vi.stubEnv("XDG_RUNTIME_DIR", root);
    await expect(call("generate", request)).rejects.toThrow("XDG_RUNTIME_DIR");
    expect(tcpRequests).toBe(0);
  });

  it("refuses Linux runtime roots with group access or symlinks", async () => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: "linux" } }));
    const link = join(state.root, "link");
    symlinkSync(state.root, link);
    vi.stubEnv("XDG_RUNTIME_DIR", link);
    await expect(chooseUpstream()).rejects.toThrow("not a private directory");
    vi.stubEnv("XDG_RUNTIME_DIR", state.root);
    chmodSync(state.root, 0o750);
    await expect(call("generate", request)).rejects.toThrow("not a private directory");
    expect(tcpRequests).toBe(0);
  });

  it("keeps Windows BYOK disabled", async () => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    await expect(call("generate", request)).rejects.toThrow("requires macOS or Linux");
    expect(tcpRequests).toBe(0);
  });

  const insecure: Record<string, () => Promise<void>> = {
    "mode 0666 socket": async () => chmodSync(await secureSocket(), 0o666),
    "symlinked socket": async () => {
      const real = join(state.root, "real.sock");
      await listen(mcpHandler(), real);
      chmodSync(real, 0o600);
      symlinkSync(real, join(dir(), "byok.sock"));
    },
    "regular file": async () => writeFileSync(join(dir(), "byok.sock"), "", { mode: 0o600 }),
    "directory mode 0755": async () => {
      await secureSocket();
      chmodSync(join(state.root, "diffusionstudio"), 0o755);
    },
  };
  for (const [name, setup] of Object.entries(insecure)) {
    it(`refuses ${name} and never tries TCP`, async () => {
      await setup();
      await expect(call("generate", request)).rejects.toThrow(/BYOK|private/);
      await expect(call("job", { id: "byok:1" })).rejects.toThrow(/BYOK|private/);
      expect(tcpRequests).toBe(0);
    });
  }

  it("rejects estimate and maxCredits before any network", async () => {
    await secureSocket();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    for (const flag of [{ estimate: true }, { maxCredits: 5 }]) {
      await expect(call("generate", { ...request, ...flag })).rejects.toThrow(/Cloud-only/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(tcpRequests).toBe(0);
  });

  it("keeps a Cloud generate on TCP", async () => {
    await secureSocket();
    await expect(call("generate", { model: "nano-banana-2", prompt: "x" })).rejects.toThrow();
    expect(tcpRequests).toBeGreaterThan(0);
  });
});

describe("generate command", () => {
  it("rejects estimate with --provider before resolving any path", async () => {
    vi.resetModules();
    fsSpy.exists.mockClear();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => { throw new Error("exit"); }) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => { });
    const argv = process.argv;
    process.argv = ["node", "diffusion", "generate", "fal-ai/flux-2/klein/9b", '{"images":[{"path":"./nope.png"}]}', "--provider", "fal", "--estimate"];
    try {
      await import("./index").catch(() => { });
    } finally {
      process.argv = argv;
    }
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join()).toMatch(/Cloud-only/);
    expect(fsSpy.exists).not.toHaveBeenCalled();
    expect(tcpRequests).toBe(0);
  });
});

describe("BYOK command routing", () => {
  async function run(...args: string[]) {
    vi.resetModules();
    received.length = 0;
    const log = vi.spyOn(console, "log").mockImplementation(() => { });
    const exit = vi.spyOn(process, "exit").mockImplementation((() => { throw new Error("exit"); }) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => { });
    const argv = process.argv;
    process.argv = ["node", "diffusion", ...args];
    try {
      await import("./index").catch(() => { });
      await vi.waitFor(() => expect(received.length + exit.mock.calls.length).toBeGreaterThan(0));
    } finally {
      process.argv = argv;
    }
    return { log, exit, error };
  }

  it("keeps report --byok local and never submits a GitHub issue", async () => {
    await secureSocket();
    await run("report", "--byok");
    expect(received).toEqual([expect.objectContaining({ name: "logs", arguments: { byok: true } })]);
    expect(tcpRequests).toBe(0);
  });

  it("sends the named model of a provider over the socket", async () => {
    await secureSocket();
    await run("generate", "music_v1", "--provider", "elevenlabs", "-p", "calm piano", '{"duration":20}');
    expect(received[0]).toMatchObject({ name: "generate", arguments: { model: "music_v1", provider: "elevenlabs", prompt: "calm piano", duration: 20 } });
    expect(tcpRequests).toBe(0);
  });

  it("runs the provider's default model when none is named", async () => {
    await secureSocket();
    await run("generate", "--provider", "elevenlabs", "-p", "Hello");
    expect(received[0]!.arguments).toMatchObject({ model: "eleven_multilingual_v2", provider: "elevenlabs" });
  });

  it("needs a model or a provider", async () => {
    const { exit, error } = await run("generate", "-p", "Hello");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join()).toMatch(/model is required/);
  });
});

describe("mcp proxy upstream", () => {
  it("uses the validated socket when it exists", async () => {
    await secureSocket();
    expect((await chooseUpstream()).privateSocket).toBe(true);
  });

  it("fails closed on an insecure socket", async () => {
    chmodSync(await secureSocket(), 0o666);
    await expect(chooseUpstream()).rejects.toThrow(/private/);
  });

  it("uses TCP, saying so on stderr, when no socket appears", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => { });
    const route = await chooseUpstream();
    expect(route.privateSocket).toBe(false);
    const send = vi.fn().mockResolvedValue(undefined);
    for (const params of [{ name: "generate", arguments: request }, { name: "job", arguments: { id: job.id } }, { name: "logs", arguments: { byok: true } }]) {
      await forwardMessage(route, { send }, { jsonrpc: "2.0", method: "tools/call", id: 1, params });
    }
    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ code: -32000 }) }));
    expect(tcpRequests).toBe(0);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
