import assert from "node:assert/strict";
import { test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { startChat } from "../../apps/desktop-tauri/sidecar/chat";
import { FakeHarness } from "../../packages/agent-chat/src/host/fake";
import type { HostMsg } from "../../packages/agent-chat/src/protocol";

type Socket = {
  data: object;
  send(frame: string): void;
};

test("chat transport streams and cancels through the existing host", async () => {
  const stage = fileURLToPath(new URL("../../apps/desktop-tauri/target/m8-check/", import.meta.url));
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
    assert.equal(authorize("wrong", "http://tauri.localhost")?.status, 401);
    assert.equal(authorize(token, "http://tauri.localhost.evil")?.status, 403);
    assert.equal(authorize(token, "http://tauri.localhost", "other.local")?.status, 403);
    assert.equal(authorize(token, "http://tauri.localhost"), undefined);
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
    await chat.stop();
    assert.ok(stopped);
  } finally {
    Bun.serve = serve;
    await rm(dataDir, { recursive: true, force: true });
  }
});
