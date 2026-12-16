import { randomBytes, timingSafeEqual } from "node:crypto";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { AgentHost } from "../../../packages/agent-chat/src/host/host";
import { ChatStore } from "../../../packages/agent-chat/src/host/store";
import { hydrateAcpEnv, knownDirs, type HostEnv } from "../../../packages/agent-chat/src/host/env";
import { newItemId, type Harness, type HarnessSession, type McpConfig } from "../../../packages/agent-chat/src/host/harness";

declare const ORBITAL_TAURI2_SMOKE: boolean;
const smoke = typeof ORBITAL_TAURI2_SMOKE === "boolean" && ORBITAL_TAURI2_SMOKE;
const origin = "tauri://localhost";
const hostname = "127.0.0.1";
const maxMcpBody = 16 * 1024;
const redacted = "[redacted]";
const defaultPath = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
type ChatScope = { cwd: string; generation: string; abort: AbortController };

function mcpTransport(value: unknown): { url: string; authorization: string } | null {
  const { url, authorization } = (value ?? {}) as { url?: unknown; authorization?: unknown };
  if (typeof url !== "string" || typeof authorization !== "string" ||
      authorization.length !== 39 || !/^Bearer [a-f0-9]{32}$/.test(authorization)) return null;
  const port = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/chat-mcp$/.exec(url)?.[1];
  return port && Number(port) <= 65535 && url === `http://${hostname}:${port}/chat-mcp`
    ? { url, authorization } : null;
}

export async function startChat(params: unknown, harnesses: Harness[]) {
  const { dataDir, version, mcp, cli } = (params ?? {}) as {
    dataDir?: unknown; version?: unknown; mcp?: unknown; cli?: unknown;
  };
  if (typeof dataDir !== "string" || !isAbsolute(dataDir) || typeof version !== "string") {
    throw new Error("Invalid agent host configuration");
  }

  const token = randomBytes(32).toString("hex");
  const expected = Buffer.from(token);
  const transport = mcpTransport(mcp);
  const cliPath = typeof cli === "string" && isAbsolute(cli) ? cli : undefined;
  const capabilities = new Map<string, ChatScope>();
  const shutdown = new AbortController();
  const privateTokens = [token, ...(transport ? [transport.authorization.slice(7)] : [])];
  let acpEnv: Promise<HostEnv> | undefined;
  const getAcpEnv = () => acpEnv ??= hydrateAcpEnv().then(({ env }) => ({
    env: { ...env, PATH: [...new Set([...(env.PATH ?? "").split(delimiter).filter(isAbsolute), ...defaultPath.split(delimiter)])].join(delimiter) },
    extraDirs: env.HOME === homedir() ? knownDirs().filter(isAbsolute) : [],
  }));

  function redact(text: string, capability?: string) {
    for (const secret of privateTokens) text = text.replaceAll(secret, redacted);
    return capability ? text.replaceAll(capability, redacted) : text;
  }

  function safeError(error: unknown, capability?: string) {
    return new Error(redact(error instanceof Error ? error.message : String(error), capability));
  }

  function scrub<T>(value: T, capability?: string): T {
    const frame = JSON.stringify(value);
    if (frame === undefined) return value;
    const safe = redact(frame, capability);
    return safe === frame ? value : JSON.parse(safe);
  }

  const wrapped: Harness[] = harnesses.map((harness) => ({
    id: harness.id,
    async probe(env, signal) {
      try {
        const acp = harness.id === "antigravity" || harness.id === "opencode2";
        if (acp && smoke) return { id: harness.id, label: harness.id, status: "not-installed", models: [] };
        const childEnv = acp ? await getAcpEnv() : env;
        signal.throwIfAborted();
        return scrub(await harness.probe(childEnv, signal, acp));
      } catch (error) {
        throw safeError(error);
      }
    },
    async open(options): Promise<HarnessSession> {
      const acp = harness.id === "antigravity" || harness.id === "opencode2";
      let config: McpConfig | null = null;
      let capability: string | undefined;
      let scope: ChatScope | undefined;
      const signal = options.signal ? AbortSignal.any([shutdown.signal, options.signal]) : shutdown.signal;
      // ACP passes the URL over stdio. Claude and Codex put it in argv.
      if (harness.id === "pi" && cliPath) config = { name: "diffusion", url: "", cli: cliPath };
      const revoke = () => {
        if (!capability) return;
        capabilities.get(capability)?.abort.abort();
        capabilities.delete(capability);
      };
      const secrets = [...privateTokens];
      const pending = new Map<string, string>();
      function filterText(itemId: string, text: string) {
        text = redact(text, capability);
        // Keep only the trailing text that could complete a secret in a later delta.
        let keep = 0;
        for (const secret of secrets) {
          for (let length = Math.min(text.length, secret.length - 1); length > keep; length--) {
            if (text.endsWith(secret.slice(0, length))) {
              keep = length;
              break;
            }
          }
        }
        pending.set(itemId, keep ? text.slice(-keep) : "");
        return text.slice(0, text.length - keep);
      }
      function filterEmit(emit: typeof options.emit): typeof options.emit {
        return (event) => {
          if (event.type === "item.started" && (event.item.kind === "assistant" || event.item.kind === "reasoning")) {
            const item = event.item;
            event = { ...event, item: { ...item, text: filterText(item.id, item.text) } };
          } else if (event.type === "item.delta") {
            const tail = pending.get(event.itemId);
            if (tail === undefined) return;
            const text = filterText(event.itemId, tail + event.text);
            if (!text) return;
            event = { ...event, text };
          } else if (event.type === "item.completed") {
            pending.delete(event.item.id);
          }
          emit(scrub(event, capability));
        };
      }
      try {
        const env = acp ? await getAcpEnv() : options.env;
        signal.throwIfAborted();
        if (transport && acp) {
          const cwd = isAbsolute(options.cwd) && await realpath(options.cwd).catch(() => null);
          if (!cwd) throw new Error("The chat project is not active.");
          const expected = options.documentGeneration;
          // The admitted editor can resolve its project before it registers DAPI.
          const wait = expected ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : signal;
          let generation = await pinGeneration(transport, cwd, wait);
          while (expected && generation === null && !wait.aborted) {
            await delay(250, undefined, { signal: wait }).catch(() => {});
            generation = await pinGeneration(transport, cwd, wait);
          }
          if (!generation || (expected && generation !== expected)) throw new Error("The chat project is not active.");
          signal.throwIfAborted();
          capability = randomBytes(32).toString("hex");
          secrets.push(capability);
          scope = { cwd, generation, abort: new AbortController() };
          capabilities.set(capability, scope);
          config = { name: "diffusion", url: `http://${hostname}:${server.port}/mcp/${capability}` };
        }
        if (!config && (transport || cliPath)) {
          options.emit({
            type: "item.completed",
            item: { id: newItemId("n"), kind: "notice", level: "info", text: "Editor tools unavailable" },
          });
        }
        const session = await harness.open({ ...options, env, signal, privateAcp: acp, mcp: config, emit: filterEmit(options.emit) });
        if (scope && transport && await pinGeneration(transport, scope.cwd, signal) !== scope.generation) {
          revoke();
          await session.close();
          throw new Error("The chat project is not active.");
        }
        return {
          get resume() { return scrub(session.resume, capability); },
          isCurrent: scope && transport ? async (turnSignal, expected) =>
            !scope.abort.signal.aborted && (!expected || expected === scope.generation) &&
            await pinGeneration(transport, scope.cwd, AbortSignal.any([shutdown.signal, turnSignal])) === scope.generation : undefined,
          async send(text, model, emit, turnSignal) {
            try {
              if (shutdown.signal.aborted) return { status: "interrupted" };
              const beforePrompt = scope && transport ? async () => {
                const signal = turnSignal ? AbortSignal.any([shutdown.signal, turnSignal]) : shutdown.signal;
                if (await pinGeneration(transport, scope.cwd, signal) !== scope.generation) {
                  revoke();
                  throw new Error("The chat project is not active.");
                }
              } : undefined;
              return scrub(await session.send(text, model, filterEmit(emit), turnSignal, beforePrompt), capability);
            } catch (error) {
              throw safeError(error, capability);
            } finally {
              // Preserve ordinary endings while masking a truncated credential prefix.
              for (const [itemId, tail] of pending) {
                if (tail) emit({ type: "item.delta", itemId, text: tail.length >= 8 ? redacted : tail });
              }
              pending.clear();
            }
          },
          respond: (id, response) => session.respond(id, response),
          interrupt: () => session.interrupt(),
          async close() {
            revoke();
            await session.close();
          },
        };
      } catch (error) {
        revoke();
        throw safeError(error, capability);
      }
    },
  }));
  const host = new AgentHost({
    store: new ChatStore(dataDir),
    harnesses: wrapped,
    env: Promise.resolve({
      env: { HOME: homedir(), PATH: defaultPath },
      extraDirs: knownDirs(),
    }),
    // Session wrappers select and scope actual tools without sharing a live URL.
    mcp: transport || cliPath ? { name: "diffusion", url: "" } : null,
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
    maxRequestBodySize: maxMcpBody,
    fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/mcp/")) {
        if (request.headers.has("origin") || request.headers.get("host") !== `${hostname}:${server.port}`) {
          return new Response(null, { status: 403 });
        }
        const capability = capabilities.get(url.pathname.slice("/mcp/".length));
        if (!accepting || !transport || !capability || url.search || url.href.endsWith("?")) {
          return new Response(null, { status: 404 });
        }
        if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
        server.timeout(request, 210);
        return forwardMcp(request, transport, capability);
      }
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
            socket.send(redact(JSON.stringify(message)));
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
    clearHistory(projectId: string) {
      return host.clearChatHistory(projectId);
    },
    async stop() {
      accepting = false;
      shutdown.abort();
      for (const { abort } of capabilities.values()) abort.abort();
      capabilities.clear();
      await server.stop(true);
      await host.stop();
    },
  };
}

async function pinGeneration(
  transport: NonNullable<ReturnType<typeof mcpTransport>>,
  cwd: string,
  signal: AbortSignal,
): Promise<string | null | undefined> {
  try {
    const response = await fetch(transport.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: transport.authorization },
      body: JSON.stringify({ cwd }),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return response.status === 409 ? null : undefined;
    }
    const generation = await response.json();
    return typeof generation === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(generation)
      ? generation : undefined;
  } catch {
    return undefined;
  }
}

async function forwardMcp(
  request: Request,
  transport: NonNullable<ReturnType<typeof mcpTransport>>,
  { cwd, generation, abort }: ChatScope,
) {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return new Response(null, { status: 415 });
  }
  const headers = new Headers({ "content-type": "application/json", authorization: transport.authorization });
  const version = request.headers.get("mcp-protocol-version");
  if (version !== null) {
    if (!["2025-11-25", "2025-06-18", "2025-03-26"].includes(version)) return new Response(null, { status: 400 });
    headers.set("mcp-protocol-version", version);
  }
  let rpc: unknown;
  try {
    rpc = await request.json();
  } catch {
    return new Response(null, { status: 400 });
  }
  const body = JSON.stringify({ cwd, generation, rpc });
  if (Buffer.byteLength(body) > maxMcpBody) return new Response(null, { status: 413 });
  try {
    const response = await fetch(transport.url, {
      method: "POST",
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.any([request.signal, abort.signal, AbortSignal.timeout(200_000)]),
    });
    return new Response(response.body, {
      status: response.status,
      headers: response.headers.get("content-type") === "application/json" ? { "content-type": "application/json" } : {},
    });
  } catch {
    return new Response(null, { status: 502 });
  }
}
