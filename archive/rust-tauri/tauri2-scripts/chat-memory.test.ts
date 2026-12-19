import assert from "node:assert/strict";
import { spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { startChat } from "../../apps/desktop-tauri2/sidecar/chat";
import { mcpInstructions } from "../../apps/desktop-tauri2/sidecar/mcp-docs";
import { AgentHost } from "../../packages/agent-chat/src/host/host";
import { ChatStore, type ChatMeta } from "../../packages/agent-chat/src/host/store";
import { AcpHarness } from "../../packages/agent-chat/src/host/antigravity";
import * as hostEnv from "../../packages/agent-chat/src/host/env";
import { FakeHarness } from "../../packages/agent-chat/src/host/fake";
import { emptyTranscript, reduce } from "../../packages/agent-chat/src/reduce";
import type { ChatEvent, HostMsg } from "../../packages/agent-chat/src/protocol";

type Socket = {
  data: object;
  send(frame: string): void;
};

test("chat transport streams and cancels through the existing host", async () => {
  const stage = fileURLToPath(new URL("../../apps/desktop-tauri2/target/sidecars/", import.meta.url));
  await mkdir(stage, { recursive: true });
  const dataDir = await mkdtemp(join(stage, "chat-memory-"));
  const serve = Bun.serve;
  const harness = new FakeHarness({ tickMs: 20 });
  let options: {
    fetch(request: Request, server: { port: number; upgrade(request: Request): boolean }): Response | undefined;
    websocket: {
      open(socket: Socket): void;
      message(socket: Socket, text: string): void;
      close(socket: Socket): void;
    };
  };
  let socket: Socket;
  let stopped = false;
  Bun.serve = ((config: typeof options) => {
    options = config;
    return {
      port: 43210,
      async stop() {
        stopped = true;
        options.websocket.close(socket);
      },
    };
  }) as typeof Bun.serve;
  try {
    const chat = await startChat({ dataDir, version: "test" }, [harness]);
    const { port, token } = chat.endpoint;
    const authority = `127.0.0.1:${port}`;
    const authorize = (credential: string, origin: string, host = authority) =>
      options.fetch(new Request(`http://${authority}/?token=${credential}`, {
        headers: { origin, host },
      }), { port, upgrade: () => true });
    assert.equal(authorize("wrong", "tauri://localhost")?.status, 401);
    assert.equal(authorize(token, "tauri://localhost.evil")?.status, 403);
    assert.equal(authorize(token, "tauri://localhost", "other.local")?.status, 403);
    assert.equal(authorize(token, "tauri://localhost"), undefined);
    const messages: HostMsg[] = [];
    socket = { data: {}, send: (frame) => messages.push(JSON.parse(frame)) };
    options!.websocket.open(socket);
    const request = (id: string, method: string, params: object) =>
      options!.websocket.message(socket, JSON.stringify({ t: "req", id, method, params }));

    request("send", "turn.send", {
      projectId: "fixture", cwd: dataDir, text: "slow",
      model: { harness: "claude", model: "fake-fast" },
    });
    async function until(match: (message: HostMsg) => boolean) {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const found = messages.find(match);
        if (found) return found;
        await Bun.sleep(5);
      }
      throw new Error("Expected chat message was not delivered");
    }
    const sent = await until((message) => message.t === "res" && message.id === "send");
    assert.ok(sent.t === "res" && sent.ok);
    const { chatId } = sent.data as { chatId: string };
    await until((message) => message.t === "event" && message.event.type === "item.delta");
    await until((message) => message.t === "event" && message.event.type === "item.completed" &&
      message.event.item.kind === "notice" && message.event.item.text === "Editor tools unavailable");
    options!.websocket.close(socket);
    const sentBeforeDisconnect = messages.length;
    await Bun.sleep(50);
    assert.equal(messages.length, sentBeforeDisconnect);
    socket = { data: {}, send: (frame) => messages.push(JSON.parse(frame)) };
    options!.websocket.open(socket);
    request("open", "chats.open", { chatId });
    await until((message) => message.t === "res" && message.id === "open" && message.ok);
    request("cancel", "turn.interrupt", { chatId });
    const completed = await until((message) => message.t === "event" && message.event.type === "turn.completed");
    assert.ok(completed.t === "event" && completed.event.type === "turn.completed");
    assert.equal(completed.event.status, "interrupted");

    request("active", "turn.send", {
      projectId: "fixture", cwd: dataDir, text: "ask about format",
      model: { harness: "claude", model: "fake-fast" },
    });
    const active = await until((message) => message.t === "res" && message.id === "active");
    assert.ok(active.t === "res" && active.ok);
    const activeId = (active.data as { chatId: string }).chatId;
    await until((message) => message.t === "event" && message.chatId === activeId && message.event.type === "request.opened");
    assert.deepEqual((await chat.clearHistory("fixture")).removed.sort(), [chatId, activeId].sort());
    await until((message) => message.t === "event" && message.chatId === activeId &&
      message.event.type === "turn.completed" && message.event.status === "interrupted");
    harness.sessions.at(-1)?.opened.emit({
      type: "item.completed",
      item: { id: "late", kind: "assistant", text: "late callback" },
    });
    await chat.stop();
    assert.deepEqual(await new ChatStore(dataDir).list(), []);
    assert.deepEqual(await readdir(join(dataDir, "chats")), []);

    assert.ok(stopped);
  } finally {
    Bun.serve = serve;
    await rm(dataDir, { recursive: true, force: true });
  }
});

test.each(["antigravity", "opencode2"] as const)("%s scopes new and resumed ACP sessions, cancels and reaps children", async (harnessId) => {
  const dataDir = await mkdtemp(join(await realpath(tmpdir()), "s21-chat-"));
  const projectA = join(dataDir, "a");
  const projectB = join(dataDir, "b");
  const activityFile = join(dataDir, "activity.jsonl");
  const loadFailure = join(dataDir, "load-failure");
  const releaseConfiguration = join(dataDir, "release-configuration");
  const binary = join(dataDir, harnessId === "antigravity" ? "agy" : "opencode");
  const authorization = `Bearer ${"d".repeat(32)}`;
  let activeProject = projectB;
  let activeGeneration = crypto.randomUUID();
  let replaceOnTool = false;
  let pins = 0;
  let dispatched = 0;
  let redirectRequests = 0;
  let redirectTools = false;
  let upstream: ReturnType<typeof Bun.serve> | undefined;
  let chat: Awaited<ReturnType<typeof startChat>> | undefined;
  let socket: WebSocket | undefined;
  const hydration = spyOn(hostEnv, "hydrateAcpEnv").mockResolvedValue({
    env: { HOME: dataDir, PATH: dataDir }, extraDirs: [],
  });
  const activity = async () => (await readFile(activityFile, "utf8")).trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as { pid: number; method: string; mcp: string });
  try {
    upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (new URL(request.url).pathname === "/redirect") {
          redirectRequests++;
          return new Response(null, { status: 500 });
        }
        assert.equal(new URL(request.url).pathname, "/chat-mcp");
        assert.equal(request.method, "POST");
        assert.equal(request.headers.get("authorization"), authorization);
        assert.equal(request.headers.get("x-fixture-unsafe"), null);
        const { cwd, generation, rpc } = await request.json();
        if (!rpc) {
          assert.equal(cwd, projectA);
          assert.equal(generation, undefined);
          pins++;
          return cwd === activeProject ? Response.json(activeGeneration) : new Response(null, { status: 409 });
        }
        assert.equal(request.headers.get("mcp-protocol-version"), "2025-06-18");
        assert.equal(typeof generation, "string");
        if (redirectTools) return Response.redirect(new URL("/redirect", request.url), 307);
        if (replaceOnTool) activeGeneration = crypto.randomUUID();
        if (cwd !== activeProject || generation !== activeGeneration) {
          return Response.json({ jsonrpc: "2.0", id: rpc.id, error: { code: -32000, message: "The chat project is not active." } });
        }
        assert.equal(rpc.method, "tools/call");
        assert.equal(rpc.params.name, "context");
        dispatched++;
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: { editor: "project A" } } });
      },
    });
    const mcp = { url: `http://127.0.0.1:${upstream.port}/chat-mcp`, authorization };
    await mkdir(projectA);
    await mkdir(projectB);
    await writeFile(activityFile, "");
    await writeFile(binary, `#!${process.execPath}
      if (process.argv.includes("--version")) { console.log("2.0.0"); process.exit(0); }
      const assert = require("node:assert/strict");
      const fs = require("node:fs");
      const lines = require("node:readline").createInterface({ input: process.stdin });
      const send = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
      let mcp;
      lines.on("line", async (line) => {
        const { id, method, params } = JSON.parse(line);
        if (method === "initialize") return send({ id, result: {} });
        if (method === "session/new" || method === "session/load") {
          mcp = params.mcpServers[0]?.url;
          if (mcp) {
            assert.equal(params.cwd, process.cwd());
            assert.ok(!process.argv.join(" ").includes(mcp));
            assert.ok(!JSON.stringify(process.env).includes(mcp));
            fs.appendFileSync(${JSON.stringify(activityFile)}, JSON.stringify({ pid: process.pid, method, mcp }) + "\\n");
          } else {
            assert.equal(params.cwd, "/");
          }
          if (method === "session/load") {
            assert.equal(params.sessionId, "session");
            if (fs.existsSync(${JSON.stringify(loadFailure)})) return send({ id, error: { code: -32000, message: "Fixture load failed" } });
          }
          return send({ id, result: { sessionId: "session", models: { currentModelId: "fake", availableModels: [{ modelId: "fake" }, { modelId: "other" }] },
            configOptions: [{ id: "model", currentValue: "fake", options: [{ value: "fake" }, { value: "other" }] }] } });
        }
        if (mcp && (method === "session/set_model" || method === "session/set_config_option")) {
          fs.appendFileSync(${JSON.stringify(activityFile)}, JSON.stringify({ pid: process.pid, method: "configure", mcp }) + "\\n");
          const deadline = Date.now() + 4000;
          while (!fs.existsSync(${JSON.stringify(releaseConfiguration)}) && Date.now() < deadline) await Bun.sleep(5);
          return send({ id, result: {} });
        }
        if (method !== "session/prompt") return send({ id, result: {} });
        fs.appendFileSync(${JSON.stringify(activityFile)}, JSON.stringify({ pid: process.pid, method, mcp }) + "\\n");
        const headers = {
          "content-type": "application/json",
          "mcp-protocol-version": "2025-06-18",
          "x-fixture-unsafe": "discard me",
          authorization: "discard me",
        };
        const body = JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "context" } });
        const post = (url, extra = {}) => fetch(url, { method: "POST", body, headers: { ...headers, ...extra } });
        assert.equal((await post(mcp, { origin: "tauri://localhost" })).status, 403);
        assert.equal((await post(mcp + "0")).status, 404);
        assert.equal((await post(mcp + "?unexpected")).status, 404);
        assert.equal((await fetch(mcp)).status, 405);
        const reply = await post(mcp);
        if (reply.ok) {
          const message = await reply.json();
          if (message.result) {
            const update = (update) => send({ method: "session/update", params: { update } });
            const chunk = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
            const split = mcp.lastIndexOf("/") + 1;
            chunk("Editor returned " + message.result.structuredContent.editor + " " + mcp.slice(0, split + 1));
            chunk(mcp.slice(split + 1, split + 33));
            chunk(mcp.slice(split + 33) + " after split");
            update({ sessionUpdate: "tool_call", toolCallId: "fixture-tool", title: "Fixture tool" });
            update({ sessionUpdate: "tool_call_update", toolCallId: "fixture-tool", status: "completed", rawOutput: { url: mcp } });
            return send({ id, result: { stopReason: "end_turn" } });
          }
          return send({ id, error: { code: -32000, message: message.error.message } });
        }
        // Deliberately echo both synthetic secrets in an adapter error.
        send({ id, error: { code: -32000, message: "MCP status " + reply.status + " " + mcp + " ${authorization}" } });
      });
    `, { mode: 0o700 });
    const harness = new AcpHarness(harnessId);
    chat = await startChat({ dataDir, version: "test", mcp }, [harness]);
    const { port, token } = chat.endpoint;
    const messages: HostMsg[] = [];
    socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`, {
      headers: { origin: "tauri://localhost" },
    });
    socket.addEventListener("message", (e) => messages.push(JSON.parse(e.data)));
    await new Promise<void>((resolve, reject) => {
      socket!.addEventListener("open", () => resolve(), { once: true });
      socket!.addEventListener("error", reject, { once: true });
    });

    let chatId: string | undefined;
    async function waitFor<T>(find: () => T | undefined | false | Promise<T | undefined | false>) {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const match = await find();
        if (match) return match;
        await Bun.sleep(5);
      }
      throw new Error("ACP fixture timed out");
    }
    async function turn(id: string, generation = activeGeneration, afterAccepted?: () => Promise<void>, model = "fake") {
      const before = messages.length;
      socket!.send(JSON.stringify({
        t: "req", id, method: "turn.send", params: {
          chatId, projectId: "project-a", cwd: projectA, text: id,
          model: { harness: harnessId, model },
          documentGeneration: generation,
        },
      }));
      const sent = await waitFor(() => messages.slice(before).find((m) => m.t === "res" && m.id === id));
      assert.ok(sent.t === "res" && sent.ok, JSON.stringify(sent));
      chatId = (sent.data as { chatId: string }).chatId;
      await afterAccepted?.();
      await waitFor(() => messages.slice(before).find((m) => m.t === "event" && m.event.type === "chat.updated" && m.event.chat.status === "idle"));
      const end = messages.slice(before).find((m) => m.t === "event" && m.event.type === "turn.completed");
      assert.ok(end?.t === "event" && end.event.type === "turn.completed");
      return end.event;
    }

    const beforeCancel = pins;
    assert.equal((await turn("cancelled-before-activation", activeGeneration, async () => {
      await waitFor(() => pins > beforeCancel);
      socket!.send(JSON.stringify({ t: "req", id: "interrupt", method: "turn.interrupt", params: { chatId } }));
    })).status, "interrupted");
    assert.deepEqual(await activity(), []);
    chatId = undefined;

    assert.equal((await turn("delayed-dashboard-activation", activeGeneration, async () => {
      await Bun.sleep(2300);
      assert.deepEqual(await activity(), []);
      activeProject = projectA;
    })).status, "completed");
    assert.equal(dispatched, 1);
    assert.ok(JSON.stringify(messages).includes("Editor returned project A"));
    const [first] = await activity();
    assert.equal(first.method, "session/new");
    process.kill(first.pid, 0);

    // A navigation during an in-flight prompt must never update its pinned URL.
    replaceOnTool = true;
    assert.match((await turn("generation-changed-during-prompt")).error ?? "", /chat project is not active/);
    replaceOnTool = false;
    assert.equal(dispatched, 1);
    const firstGeneration = activeGeneration;
    activeProject = projectB;
    activeGeneration = crypto.randomUUID();
    activeProject = projectA;
    assert.match((await turn("stale-document", firstGeneration)).error ?? "", /chat project is not active/);
    assert.equal(dispatched, 1);
    assert.throws(() => process.kill(first.pid, 0), { code: "ESRCH" });
    const oldUrl = () => fetch(first.mcp, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    assert.equal((await oldUrl()).status, 404);

    await writeFile(loadFailure, "");
    const beforeLoadError = (await activity()).length;
    assert.match((await turn("load-fails")).error ?? "", /Could not resume/);
    const failed = (await activity()).slice(beforeLoadError);
    assert.deepEqual(failed.map(({ method }) => method), ["session/load"]);
    assert.throws(() => process.kill(failed[0].pid, 0), { code: "ESRCH" });
    await rm(loadFailure);
    const beforeResume = (await activity()).length;
    assert.equal((await turn("resume-with-current-scope")).status, "completed");
    const resumed = (await activity()).slice(beforeResume);
    assert.deepEqual(resumed.map(({ method }) => method), ["session/load", "session/prompt"]);
    assert.notEqual(resumed[0].mcp, first.mcp);
    assert.notEqual(resumed[0].mcp, failed[0].mcp);
    assert.equal((await oldUrl()).status, 404);
    assert.equal(dispatched, 2);

    activeGeneration = crypto.randomUUID();
    const beforeReload = (await activity()).length;
    assert.equal((await turn("reload-same-project")).status, "completed");
    const reloaded = (await activity()).slice(beforeReload);
    assert.deepEqual(reloaded.map(({ method }) => method), ["session/load", "session/prompt"]);
    assert.notEqual(reloaded[0].mcp, resumed[0].mcp);
    assert.equal(dispatched, 3);

    const beforeConfiguration = (await activity()).length;
    const changedWhileConfiguring = await turn("switch-during-configuration", activeGeneration, async () => {
      await waitFor(async () => (await activity()).slice(beforeConfiguration).some(({ method }) => method === "configure"));
      activeProject = projectB;
      activeGeneration = crypto.randomUUID();
      await writeFile(releaseConfiguration, "");
    }, "other");
    assert.match(changedWhileConfiguring.error ?? "", /chat project is not active/);
    assert.deepEqual((await activity()).slice(beforeConfiguration).map(({ method }) => method), ["configure"]);
    assert.equal(dispatched, 3);
    activeProject = projectA;

    redirectTools = true;
    assert.match((await turn("redirect")).error ?? "", /MCP status 502/);
    assert.equal(redirectRequests, 0);
    await upstream.stop(true);
    upstream = undefined;
    const lost = await turn("transport-lost");
    assert.equal(lost.status, "failed");
    assert.match(lost.error ?? "", /chat project is not active/);
    assert.equal(dispatched, 3);

    await chat.stop();
    chat = undefined;
    for (const { pid } of await activity()) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
    const events = await readFile(join(dataDir, "chats", chatId!, "events.jsonl"), "utf8");
    assert.match(events, /MCP status 502 .*\[redacted\]/);
    assert.ok(!events.includes(authorization.slice(7)));
    assert.ok(!JSON.stringify(messages).includes(authorization.slice(7)));
    const renderer = messages.flatMap((message) =>
      message.t === "event" && message.chatId === chatId ? [message.event] : []);
    const stored = events.trim().split("\n").map((line): ChatEvent => JSON.parse(line));
    for (const sink of [renderer, stored]) {
      let transcript = emptyTranscript();
      for (const event of sink) {
        transcript = reduce(transcript, event);
        // A later completed item must not hide a leak already delivered as a delta.
        assert.ok(!/\/mcp\/[a-f0-9]{64}/.test(JSON.stringify(transcript)));
      }
      assert.ok(transcript.items.some((item) => item.kind === "assistant" &&
        /Editor returned project A .*\/mcp\/\[redacted\] after split/.test(item.text)));
      assert.ok(transcript.items.some((item) => item.kind === "tool" && item.status === "done" &&
        item.output?.includes("/mcp/[redacted]")));
    }
    assert.ok(!/\/mcp\/[a-f0-9]{64}/.test(events + JSON.stringify(messages)));
  } finally {
    hydration.mockRestore();
    socket?.close();
    await chat?.stop();
    await upstream?.stop(true);
    await rm(dataDir, { recursive: true, force: true });
  }
}, 20_000);


function fixtureMeta(id: string, projectId: string, cwd: string): ChatMeta {
  return {
    id, projectId, cwd, title: id, harness: "claude", model: "fake-fast",
    status: "idle", createdAt: 1, updatedAt: 1, resume: null,
  };
}

test("confirmed clear drains a pending send, isolates projects and reports partial persistence failures", async () => {
  const dir = await mkdtemp(join(tmpdir(), "clear-chat-"));
  const writing = Promise.withResolvers<void>();
  const releaseWrite = Promise.withResolvers<void>();
  let removing = false;
  let failRemoval = true;
  class Store extends ChatStore {
    override writeMeta(meta: ChatMeta) {
      if (meta.id === "pending" && meta.status === "running") {
        return super.writeMeta(meta).then(() => {
          writing.resolve();
          return releaseWrite.promise;
        });
      }
      return super.writeMeta(meta);
    }
    override async remove(id: string) {
      if (id === "pending") removing = true;
      if (id === "retry" && failRemoval) throw new Error("fixture deletion failure");
      await super.remove(id);
    }
  }
  const store = new Store(dir);
  const harness = new FakeHarness();
  const options = { harnesses: [harness], env: Promise.resolve({ env: {}, extraDirs: [] }), mcp: null, version: "test" };
  const host = new AgentHost({ ...options, store });
  const replies = new Map<string, (message: Extract<HostMsg, { t: "res" }>) => void>();
  const link = host.connect({ send(message) {
    if (message.t === "res") replies.get(message.id)?.(message);
  } });
  function request(id: string, method: string, params: object) {
    return new Promise<Extract<HostMsg, { t: "res" }>>((resolve) => {
      replies.set(id, resolve);
      link.receive(JSON.stringify({ t: "req", id, method, params }));
    });
  }
  try {
    await Promise.all([
      store.writeMeta(fixtureMeta("pending", "clear", dir)),
      store.writeMeta(fixtureMeta("retry", "clear", dir)),
      store.writeMeta(fixtureMeta("other", "keep", dir)),
      store.writeMeta(fixtureMeta("conflict", "clear", dir)),
    ]);
    await host.start();
    await store.writeMeta(fixtureMeta("conflict", "keep", dir));
    await writeFile(join(dir, "chats", ".DS_Store"), "fixture");
    await symlink(join(dir, "chats", "other"), join(dir, "chats", "alias"), "dir");
    const params = { projectId: "clear", cwd: dir, text: "hello", model: { harness: "claude", model: "fake-fast" } };
    const send = request("pending", "turn.send", { ...params, chatId: "pending" });
    await writing.promise;
    // The store already has a write before the removal request is enqueued.
    const append = store.append("pending", { type: "turn.completed", turnId: "fixture", status: "interrupted" });
    const clear = host.clearChatHistory("clear");
    const duplicate = host.clearChatHistory("clear");
    for (const reply of [
      await request("open", "chats.open", { chatId: "pending" }),
      await request("new", "turn.send", params),
    ]) {
      assert.ok(!reply.ok);
      assert.equal(reply.error.code, "busy");
    }
    assert.ok((await request("other", "chats.open", { chatId: "other" })).ok);
    assert.equal(removing, false);
    releaseWrite.resolve();
    await append;
    assert.ok(!(await send).ok);
    assert.deepEqual(await clear, { removed: ["pending"], failed: 2 });
    assert.deepEqual(await duplicate, { removed: ["pending"], failed: 2 });
    assert.equal(harness.sessions.length, 0);
    assert.deepEqual((await new ChatStore(dir).list()).map((meta) => meta.id).sort(), ["conflict", "other", "retry"]);
    failRemoval = false;
    assert.deepEqual(await host.clearChatHistory("clear"), { removed: ["retry"], failed: 1 });
    const reopened = new AgentHost({ ...options, store: new ChatStore(dir) });
    await reopened.start();
    try {
      const result = Promise.withResolvers<HostMsg>();
      reopened.connect({ send(message) {
        if (message.t === "res") result.resolve(message);
      } }).receive(JSON.stringify({ t: "req", id: "disk", method: "chats.list", params: { projectId: "clear" } }));
      assert.deepEqual(await result.promise, { t: "res", id: "disk", ok: true, data: [] });
      assert.deepEqual(await new ChatStore(dir).readMeta("other"), fixtureMeta("other", "keep", dir));
    } finally {
      await reopened.stop();
    }
  } finally {
    releaseWrite.resolve();
    link.disconnect();
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("cold private sidecar RPC clears history before an endpoint has been requested", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cold-clear-chat-"));
  try {
    const store = new ChatStore(dir);
    await store.writeMeta(fixtureMeta("remove", "clear", dir));
    await store.writeMeta(fixtureMeta("other", "keep", dir));
    const sidecar = fileURLToPath(new URL("../../apps/desktop-tauri2/sidecar/", import.meta.url));
    const child = Bun.spawn([process.execPath, "-e", `
      import { run } from ${JSON.stringify(join(sidecar, "bootstrap.mjs"))};
      import { startChat } from ${JSON.stringify(join(sidecar, "chat.ts"))};
      Bun.serve = () => ({ port: 4242, stop() {} });
      await run((params) => startChat(params, []));
    `], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const request = (id: number, method: string, params: unknown) =>
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    request(0, "runtime.hello", { version: 1, token: "a".repeat(64) });
    request(1, "agent-chat.clear-history", { dataDir: dir, version: "test", projectId: "" });
    request(2, "agent-chat.clear-history", { dataDir: dir, version: "test", projectId: "clear" });
    request(3, "runtime.shutdown", null);
    await child.stdin.end();
    const output = await new Response(child.stdout).text();
    assert.equal(await child.exited, 0);
    const [, invalid, cleared, shutdown] = output.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(invalid.error.code, -32602);
    assert.deepEqual(cleared.result, { removed: ["remove"], failed: 0 });
    assert.equal(shutdown.result, null);
    assert.deepEqual((await new ChatStore(dir).list()).map((meta) => meta.id), ["other"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("packaged MCP instructions use only the bundle docs and fall back if they are absent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bundle-mcp-docs-"));
  try {
    const contents = join(dir, "Fixture.app", "Contents");
    const executable = join(contents, "MacOS", "orbital-sidecar");
    const docs = join(contents, "Resources", "docs");
    assert.equal(mcpInstructions(executable), mcpInstructions("/unpackaged", "/no-source"));
    await mkdir(docs, { recursive: true });
    await writeFile(join(docs, "INSTRUCTIONS.md"), "Fixture bundle instructions");
    assert.ok(mcpInstructions(executable).startsWith("Fixture bundle instructions"));
    assert.ok(mcpInstructions(executable).includes(docs));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
