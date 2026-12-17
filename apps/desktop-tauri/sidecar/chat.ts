import { randomBytes, timingSafeEqual } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { AgentHost } from "../../../packages/agent-chat/src/host/host";
import { ChatStore } from "../../../packages/agent-chat/src/host/store";
import { knownDirs } from "../../../packages/agent-chat/src/host/env";
import type { Harness } from "../../../packages/agent-chat/src/host/harness";

const origin = "http://tauri.localhost";
const hostname = "127.0.0.1";

export async function startChat(params: unknown, harnesses: Harness[]) {
  const { dataDir, version } = (params ?? {}) as { dataDir?: unknown; version?: unknown };
  if (typeof dataDir !== "string" || !isAbsolute(dataDir) || typeof version !== "string") {
    throw new Error("Invalid agent host configuration");
  }

  const token = randomBytes(32).toString("hex");
  const expected = Buffer.from(token);
  const host = new AgentHost({
    store: new ChatStore(dataDir),
    harnesses,
    env: Promise.resolve({
      env: { HOME: homedir(), PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" },
      extraDirs: knownDirs(),
    }),
    mcp: null,
    uploadDir: join(dataDir, "uploads"),
    version,
  });
  type Link = ReturnType<AgentHost["connect"]>;
  let accepting = false;
  let connections = 0;
  const server = Bun.serve({
    hostname,
    port: 0,
    development: false,
    fetch(request, server) {
      const url = new URL(request.url);
      if (request.headers.get("origin") !== origin || request.headers.get("host") !== `${hostname}:${server.port}`) {
        return new Response(null, { status: 403 });
      }
      const supplied = Buffer.from(url.searchParams.get("token") ?? "");
      if (url.pathname !== "/" || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        return new Response(null, { status: 401 });
      }
      if (!accepting || connections >= 16) return new Response(null, { status: 503 });
      if (!server.upgrade(request, { data: {} })) return new Response(null, { status: 400 });
      connections++;
    },
    websocket: {
      data: {} as { link?: Link },
      maxPayloadLength: 16 * 1024 * 1024,
      backpressureLimit: 16 * 1024 * 1024,
      closeOnBackpressureLimit: true,
      open(socket) {
        socket.data.link = host.connect({
          send(message) {
            if (message.t === "res" && !message.ok && message.error.code === "internal") {
              socket.send(JSON.stringify({ ...message, error: { code: "internal", message: "Agent request failed" } }));
              return;
            }
            socket.send(JSON.stringify(message));
          },
        });
      },
      message(socket, message) {
        if (accepting && typeof message === "string") socket.data.link?.receive(message);
      },
      close(socket) {
        connections--;
        socket.data.link?.disconnect();
      },
    },
  });
  try {
    await host.start();
    accepting = true;
  } catch (error) {
    await server.stop(true);
    throw error;
  }
  return {
    endpoint: { port: server.port, token },
    async stop() {
      accepting = false;
      await server.stop(true);
      await host.stop();
    },
  };
}
