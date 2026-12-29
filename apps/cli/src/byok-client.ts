/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// BYOK reaches the app only over its private Unix socket (macOS or Linux): never over
// the TCP endpoint, never with a key. Every connection re-validates the
// socket first, and any failure is an error, not a fallback.

import { lstatSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { request } from "node:http";
import { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MCP_PATH, isByokJobId, byokCloudOnlyFlag } from "@orbital/dapi";
import { byokSocketPaths, validateByokSocket } from "@orbital/dapi/byok-socket";
import { version } from "../../../package.json";

/** Operations restricted to the private BYOK socket. */
export function isByokCall(name: string, input: unknown): boolean {
  const args = (input ?? {}) as { byok?: boolean; provider?: unknown; id?: unknown };
  return (name === "logs" && args.byok === true) || (name === "generate" && args.provider !== undefined) || (name === "job" && isByokJobId(args.id));
}

/** Cloud-only flags are refused before any file, upload, launch or network use. */
export function rejectCloudOnly(args: { estimate?: unknown; maxCredits?: unknown }): void {
  const flag = byokCloudOnlyFlag(args);
  if (flag) throw new Error(`${flag} is a Cloud-only option and is not supported with --provider (BYOK)`);
}

export function byokSocketPath(): string {
  return byokSocketPaths().socket;
}

export function socketExists(socket: string): boolean {
  try {
    lstatSync(socket);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** fetch over the Unix socket; the body streams, so SSE works. Validates before each connection. */
export function socketFetch(socket: string): typeof fetch {
  return (input, init) =>
    new Promise((resolve, reject) => {
      try {
        validateByokSocket(socket);
      } catch (e) {
        return reject(e);
      }
      const url = new URL(input instanceof Request ? input.url : String(input));
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => (headers[key] = value));
      headers.host = "localhost";
      const req = request({ socketPath: socket, path: url.pathname + url.search, method: init?.method ?? "GET", headers }, (res) => {
        const out = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) out.append(key, item);
        }
        const status = res.statusCode ?? 502;
        const empty = [101, 204, 205, 304].includes(status);
        if (empty) res.resume();
        resolve(new Response(empty ? null : (Readable.toWeb(res) as ReadableStream), { status, headers: out }));
      });
      req.on("error", reject);
      init?.signal?.addEventListener("abort", () => req.destroy(init.signal?.reason as Error), { once: true });
      req.end(init?.body as string | undefined);
    });
}

/** `url` for a session in the project the user named (`--project`), or else wherever this process runs. */
export function sessionUrl(url: string): URL {
  const session = new URL(url);
  const project = process.env.ORBITAL_PROJECT?.trim();
  if (project) session.searchParams.set("project", resolvePath(project));
  else session.searchParams.set("cwd", process.cwd());
  return session;
}

export function socketTransport(socket: string): StreamableHTTPClientTransport {
  return new StreamableHTTPClientTransport(sessionUrl(`http://localhost${MCP_PATH}`), { fetch: socketFetch(socket) });
}

export async function connectSocket(): Promise<Client> {
  const client = new Client({ name: "diffusion", version });
  await client.connect(socketTransport(byokSocketPath()));
  return client;
}

/**
 * Waits for the app's socket after a launch, same timeout as the TCP wait.
 * A socket that is not yet private (created, not yet chmod-ed) is retried too:
 * nothing is sent until it validates, and the last failure is what is reported.
 */
export async function waitForSocket(timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  let last: unknown;
  while (Date.now() - start < timeoutMs) {
    try {
      return await (await connectSocket()).close();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  const detail = last instanceof Error ? ` (${last.message})` : "";
  throw new Error(`Diffusion Studio did not open its BYOK socket within ${Math.round(timeoutMs / 1000)}s of launching${detail}`);
}

/** The socket, once it exists or `ms` have passed: the app opens it just after its TCP endpoint. */
export async function socketAppears(socket: string, ms = 3000): Promise<boolean> {
  for (const end = Date.now() + ms; !socketExists(socket) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
  return socketExists(socket);
}
