import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../../apps/desktop-tauri2/sidecar/bootstrap.mjs", import.meta.url));
const hello = { jsonrpc: "2.0", id: 0, method: "runtime.hello", params: { version: 1, token: "a".repeat(64) } };

function start(t) {
  const child = spawn(process.execPath, [entry], { env: {}, stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const exited = once(child, "close");
  t.after(async () => {
    child.kill();
    await exited;
  });
  return {
    child,
    exited,
    write: (request) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n"),
    read: async () => JSON.parse((await lines.next()).value),
  };
}

test("authenticates before handling successive requests and reverse RPC", { timeout: 5000 }, async (t) => {
  const { write, read, exited } = start(t);
  write(hello);
  assert.deepEqual(await read(), { jsonrpc: "2.0", id: 0, result: hello.params });
  write({ id: 1, method: "unknown", params: null });
  assert.equal((await read()).error.code, -32601);
  write({ id: 2, method: "runtime.ping", params: [] });
  assert.equal((await read()).error.code, -32602);
  write({ id: 3, method: "runtime.ping", params: null });
  assert.deepEqual((await read()).result, { ready: true });
  write({ id: 4, method: "runtime.host-info", params: null });
  assert.deepEqual(await read(), { jsonrpc: "2.0", id: "child:1", method: "host.info", params: null });
  write({ id: "child:1", result: { fixture: true } });
  assert.deepEqual(await read(), { jsonrpc: "2.0", id: 4, result: { fixture: true } });
  write({ id: 5, method: "runtime.shutdown", params: null });
  assert.deepEqual(await read(), { jsonrpc: "2.0", id: 5, result: null });
  assert.deepEqual(await exited, [0, null]);
});

test("closes on a missing handshake without a reply", { timeout: 5000 }, async (t) => {
  const { child, write, exited } = start(t);
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  write({ id: 1, method: "runtime.ping", params: null });
  assert.deepEqual(await exited, [1, null]);
  assert.equal(output, "");
});

test("closes on an oversized unterminated frame", { timeout: 5000 }, async (t) => {
  const { child, exited } = start(t);
  child.stdin.write(Buffer.alloc(65537, 65));
  assert.deepEqual(await exited, [1, null]);
});

test("exits cleanly when the host closes stdin", { timeout: 5000 }, async (t) => {
  const { child, write, read, exited } = start(t);
  write(hello);
  await read();
  child.stdin.end();
  assert.deepEqual(await exited, [0, null]);
});
