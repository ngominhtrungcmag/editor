import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { query } from "@anthropic-ai/claude-agent-sdk";
import WebSocket, { WebSocketServer } from "ws";

if (process.argv.includes("--socket")) {
  const dir = await mkdtemp(join(tmpdir(), "m8-"));
  const socket = join(dir, "socket");
  const server = createServer();
  const wss = new WebSocketServer({ server });
  let peer;
  wss.on("connection", (ws) => {
    peer = ws;
    ws.on("message", (data) => ws.send(data));
  });

  wss.on("error", () => {});
  try {
    const listening = once(server, "listening");
    server.listen(socket);
    await listening;
    const ws = new WebSocket(`ws+unix:${socket}:/`);
    try {
      await once(ws, "open");
      ws.send("m8");
      const [message] = await once(ws, "message");
      assert.equal(message.toString(), "m8");
    } finally {
      ws.terminate();
    }
    console.log("ws over Unix socket passed");
  } finally {
    peer?.terminate();
    wss.close();
    if (server.listening) server.close();
    await rm(dir, { recursive: true, force: true });
  }
} else {
  const { stdout } = await promisify(execFile)("/usr/bin/printf", ["m8"], {
    env: {},
    timeout: 3000,
  });
  assert.equal(stdout, "m8");
  let discovered = false;
  const session = query({
    prompt: "local transport fixture",
    options: {
      env: {},
      spawnClaudeCodeProcess({ command, args }) {
        discovered = [command, ...args.slice(0, 1)].some((path) =>
          ["claude", "cli.js"].includes(basename(path)) && existsSync(path));
        // Let the SDK resolve its CLI, then substitute a local stub before execution.
        return spawn("/usr/bin/false", [], { env: {}, stdio: ["pipe", "pipe", "pipe"] });
      },
    },
  });
  try {
    await assert.rejects(async () => {
      for await (const _ of session) assert.fail("unexpected provider response");
    }, /exited with code 1/);
    assert.ok(discovered, "SDK did not resolve an installed CLI");
  } finally {
    session.close();
  }
  console.log("SDK CLI discovery, child failure and spawned CLI passed");
}
