import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { compileFlags } from "./launch.mjs";
import { resolveBun } from "./pinned-bun.mjs";

const origin = "tauri://localhost";
const stage = fileURLToPath(new URL("../../apps/desktop-tauri2/target/sidecars/", import.meta.url));
const fixture = fileURLToPath(new URL("./chat-fixture.ts", import.meta.url));

test("compiled chat host authorizes, streams, reconnects, cancels and shuts down", { timeout: 15000 }, async (t) => {
  const bun = resolveBun();
  mkdirSync(stage, { recursive: true });
  const temp = mkdtempSync(join(stage, "agent-test-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const executable = join(temp, "agent-host");
  execFileSync(bun, ["build", ...compileFlags, fixture, "--outfile", executable], { cwd: temp });
  const child = spawn(executable, [], { env: {}, stdio: ["pipe", "pipe", "ignore"] });
  const exited = once(child, "close");
  t.after(async () => {
    child.kill();
    await exited;
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function rpc(method, params) {
    const request = { jsonrpc: "2.0", id: id++, method, params };
    child.stdin.write(JSON.stringify(request) + "\n");
    const frame = await lines.next();
    assert.equal(frame.done, false);
    const reply = JSON.parse(frame.value);
    assert.equal(reply.id, request.id);
    assert.ok(!reply.error, reply.error?.message);
    return reply.result;
  }
  const hello = { version: 1, token: "a".repeat(64) };
  assert.deepEqual(await rpc("runtime.hello", hello), hello);
  assert.deepEqual(await rpc("runtime.ping", null), { ready: true });
  const params = { dataDir: join(temp, "data"), version: "test" };
  const endpoint = await rpc("agent-chat.endpoint", params);
  assert.deepEqual(await rpc("agent-chat.endpoint", params), endpoint);
  const { port, token } = endpoint;
  const url = `ws://127.0.0.1:${port}/?token=${token}`;
  for (const [address, options, status] of [
    [url, {}, 403],
    [url, { origin: origin + ".invalid" }, 403],
    [`ws://127.0.0.1:${port}/?token=wrong`, { origin }, 401],
  ]) {
    const denied = new WebSocket(address, options);
    assert.match((await once(denied, "error"))[0].message, new RegExp(String(status)));
  }

  async function connect() {
    const ws = new WebSocket(url, { origin });
    t.after(() => ws.terminate());
    const frames = [];
    let available;
    ws.on("message", (frame) => {
      frames.push(JSON.parse(frame));
      available?.();
    });
    await once(ws, "open");
    return {
      ws,
      send: (id, method, params) => ws.send(JSON.stringify({ t: "req", id, method, params })),
      async until(match) {
        for (;;) {
          while (frames.length) {
            const message = frames.shift();
            if (match(message)) return message;
          }
          await new Promise((resolve) => { available = resolve; });
        }
      },
    };
  }
  const first = await connect();
  first.send("send", "turn.send", { projectId: "demo", cwd: temp, text: "slow", model: { harness: "claude", model: "fake-fast" } });
  const sent = await first.until((message) => message.id === "send");
  assert.equal(sent.ok, true);
  const { chatId } = sent.data;
  await first.until((message) => message.event?.type === "item.delta");
  first.ws.close();
  await once(first.ws, "close");

  const second = await connect();
  second.send("open", "chats.open", { chatId });
  const opened = await second.until((message) => message.id === "open");
  assert.equal(opened.data.chat.id, chatId);
  second.send("cancel", "turn.interrupt", { chatId });
  const completed = await second.until((message) => message.event?.type === "turn.completed");
  assert.equal(completed.event.status, "interrupted");
  const disconnected = once(second.ws, "close");
  assert.equal(await rpc("runtime.shutdown", null), null);
  await disconnected;
  assert.deepEqual(await exited, [0, null]);
});
