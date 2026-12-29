/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `diffusion mcp`: the entry point for agents that only run stdio servers (Claude
// Desktop). A message pipe between stdio and the app's HTTP endpoint: each
// side is an SDK transport, so session handling and SSE framing are theirs,
// and the proxy blocks BYOK calls before TCP. Stdout belongs to the protocol;
// anything for a human goes to stderr.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { supportsByokSocket, validateByokSocket } from "@orbital/dapi/byok-socket";
import { APP_NAME, configuredMcpUrl, isAppDown, launchApp, ping, waitForApp } from "./cli-client";
import { byokSocketPath, isByokCall, sessionUrl, socketAppears, socketTransport } from "./byok-client";

import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

/**
 * On macOS and Linux the private socket, when the app has made one, carries the whole
 * session (Cloud, local and BYOK); a socket that fails validation is fatal.
 * Without one, the legacy TCP endpoint, where the app refuses BYOK.
 */
type Upstream = { transport: StreamableHTTPClientTransport; privateSocket: boolean };

export async function chooseUpstream(url = configuredMcpUrl()): Promise<Upstream> {
  if (supportsByokSocket() && (process.platform !== "linux" || process.env.XDG_RUNTIME_DIR)) {
    const socket = byokSocketPath();
    if (await socketAppears(socket)) {
      validateByokSocket(socket);
      return { transport: socketTransport(socket), privateSocket: true };
    }
    console.error("[diffusion mcp] BYOK socket not found: using the legacy endpoint, BYOK is unavailable");
  }
  return { transport: new StreamableHTTPClientTransport(sessionUrl(url)), privateSocket: false };
}

export function forwardMessage(upstream: Upstream, stdio: Pick<StdioServerTransport, "send">, message: JSONRPCMessage): Promise<void> {
  if (!upstream.privateSocket && "method" in message && message.method === "tools/call") {
    const { name, arguments: args } = message.params ?? {};
    if (typeof name === "string" && isByokCall(name, args)) {
      if (!("id" in message)) return Promise.resolve();
      return stdio.send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32000, message: "BYOK requires a private socket. Check the desktop app and restart diffusion mcp." },
      });
    }
  }
  return upstream.transport.send(message);
}

export async function runProxy(url = configuredMcpUrl()): Promise<void> {
  try {
    await ping();
  } catch (e) {
    if (!isAppDown(e)) throw e;
    // Launching is macOS's job; elsewhere the user starts the app by hand.
    if (!(await launchApp(true))) {
      throw new Error(`${APP_NAME} is not running. Launch the app first, then retry.`);
    }
    await waitForApp();
  }

  const route = await chooseUpstream(url);
  const upstream = route.transport;
  const stdio = new StdioServerTransport();

  const fail = (error: Error): void => {
    console.error(`[diffusion mcp] ${error.message}`);
    process.exit(1);
  };

  upstream.onmessage = (message: JSONRPCMessage) => void stdio.send(message).catch(fail);
  stdio.onmessage = (message: JSONRPCMessage) => void forwardMessage(route, stdio, message).catch(fail);
  upstream.onerror = (error) => console.error(`[diffusion mcp] ${error.message}`);
  stdio.onerror = (error) => console.error(`[diffusion mcp] ${error.message}`);
  // The app went away (quit, or the session was closed): the agent sees EOF.
  upstream.onclose = () => process.exit(0);
  // The agent went away: tell the app, which ends the session.
  stdio.onclose = () => void upstream.close().finally(() => process.exit(0));

  await upstream.start();
  await stdio.start();
}
