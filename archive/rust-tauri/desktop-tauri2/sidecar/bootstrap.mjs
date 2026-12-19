import { TextDecoder } from "node:util";

const maxFrame = 64 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });
const tokenPattern = /^[0-9a-f]{64}$/;
class HostError extends Error {}

const methods = new Map([
  ["runtime.ping", async () => ({ ready: true })],
  ["runtime.host-info", async (callHost) => callHost("host.info", null)],
]);

async function* frames(input) {
  const buffer = Buffer.alloc(maxFrame);
  let used = 0;
  for await (const chunk of input) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      if (used + end - start > maxFrame) throw new Error();
      chunk.copy(buffer, used, start, end);
      used += end - start;
      if (newline < 0) break;
      yield JSON.parse(decoder.decode(buffer.subarray(0, used)));
      used = 0;
      start = newline + 1;
    }
  }
  if (used) throw new Error();
}

async function send(message) {
  const frame = JSON.stringify({ jsonrpc: "2.0", ...message });
  if (Buffer.byteLength(frame) > maxFrame) throw new Error();
  await new Promise((resolve, reject) => {
    process.stdout.write(frame + "\n", (error) => error ? reject(error) : resolve());
  });
}

function envelope(message) {
  if (!message || message.jsonrpc !== "2.0") throw new Error();
  return message;
}

export async function run(startChat, dispatch, cleanup) {
  let chat;
  let shutdownId;
  try {
    shutdownId = await serve();
  } finally {
    try {
      await chat?.stop();
    } finally {
      await cleanup?.();
    }
  }
  if (shutdownId !== undefined) await send({ id: shutdownId, result: null });

  async function serve() {
    const input = frames(process.stdin);
    const hello = envelope((await input.next()).value);
    const token = hello.params?.token;
    if (hello.id !== 0 || hello.method !== "runtime.hello" ||
        hello.params?.version !== 1 || typeof token !== "string" || !tokenPattern.test(token)) {
      throw new Error();
    }
    await send({ id: 0, result: { version: 1, token } });

    let lastId = 0;
    let reverseId = 0;
    let reverse = Promise.resolve();
    function callHost(method, params) {
      const pending = reverse.then(() => exchangeHost(method, params));
      reverse = pending.then(() => undefined, () => undefined);
      return pending;
    }

    async function exchangeHost(method, params) {
      const id = `child:${++reverseId}`;
      await send({ id, method, params });
      const reply = envelope((await input.next()).value);
      if (reply.id !== id || Object.hasOwn(reply, "method") ||
          Object.hasOwn(reply, "error") === Object.hasOwn(reply, "result")) throw new Error();
      if (Object.hasOwn(reply, "error")) throw new HostError();
      return reply.result;
    }

    for await (const frame of input) {
      const request = envelope(frame);
      const { id, method } = request;
      if (!Number.isSafeInteger(id) || id <= lastId || typeof method !== "string" ||
          Object.hasOwn(request, "result") || Object.hasOwn(request, "error")) throw new Error();
      lastId = id;
      if (method === "runtime.shutdown") return id;
      if ((method === "agent-chat.endpoint" || method === "agent-chat.clear-history") && startChat) {
        try {
          const clearing = method === "agent-chat.clear-history";
          const projectId = request.params?.projectId;
          if (clearing && (typeof projectId !== "string" || !projectId.trim() || projectId.length > 1024)) {
            await send({ id, error: { code: -32602, message: "Invalid project identity" } });
            continue;
          }
          chat ??= await startChat(request.params);
          const result = clearing ? await chat.clearHistory(projectId) : chat.endpoint;
          await send({ id, result });
        } catch {
          await send({ id, error: { code: -32603, message: "Agent host unavailable" } });
        }
        continue;
      }
      if (dispatch && (method === "mcp.request" || method === "desktop.settings" || method === "desktop.byok" || method === "desktop.byok-listen")) {
        try {
          await send({ id, result: await dispatch(method, request.params, callHost) });
        } catch {
          await send({ id, error: { code: -32603, message: "Desktop request failed" } });
        }
        continue;
      }
      const handler = methods.get(method);
      if (!handler) {
        await send({ id, error: { code: -32601, message: "Method not found" } });
        continue;
      }
      if (request.params !== null) {
        await send({ id, error: { code: -32602, message: "Invalid params" } });
        continue;
      }
      try {
        await send({ id, result: await handler(callHost) });
      } catch (error) {
        if (!(error instanceof HostError)) throw error;
        await send({ id, error: { code: -32603, message: "Host request failed" } });
      }
    }
  }
}

export function start(startChat, dispatch, cleanup) {
  run(startChat, dispatch, cleanup).catch(() => {
    process.exitCode = 1;
    process.stdin.destroy();
  });
}

if (import.meta.main) start();
