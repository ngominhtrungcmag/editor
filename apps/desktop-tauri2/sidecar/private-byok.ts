/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { request } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DapiError, MCP_HOST, MCP_PATH, MCP_PORT, isByokProvider, isByokJobId } from "@diffusionstudio/dapi";
import { ByokSocketServer } from "../../../packages/desktop-host/src/dapi/byok-socket";
import { DapiHttpServer } from "../../../packages/desktop-host/src/dapi/http";
import { serveCatalog } from "../../../packages/desktop-host/src/dapi/tools-session";
import { mcpInstructions } from "./mcp-docs";
import { tauriByokRoot } from "./byok-path";

type Host = { path: string; token: string; version: string };

async function agentCall(host: Host, requestData: unknown): Promise<unknown> {
  const body = JSON.stringify(requestData);
  if (Buffer.byteLength(body) > 16 * 1024) throw new DapiError("invalid-input", "The request exceeds the BYOK limit.");
  return new Promise((resolve, reject) => {
    const fail = () => reject(new DapiError("unsupported", "The private BYOK host is unavailable. Check the provider dashboard if a submission was interrupted."));
    const req = request({
      socketPath: host.path,
      path: "/agent",
      method: "POST",
      headers: { Authorization: `Bearer ${host.token}`, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 64 * 1024) {
          res.destroy();
          fail();
          return;
        }
        chunks.push(chunk);
      });
      res.on("error", fail);
      res.on("end", () => {
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (res.statusCode !== 200 || !Object.hasOwn(result, "data")) {
            if (result?.error?.code === "no-credential" || result?.error?.code === "agent-access-off") {
              reject(new DapiError("unsupported", "Enable the provider and allow private local agent access in Settings."));
              return;
            }
            if (typeof result?.error?.message === "string" &&
                (result.error.code === "manual-recovery" || result.error.code === "invalid-input")) {
              reject(new DapiError(result.error.code === "manual-recovery" ? "unsupported" : "invalid-input", result.error.message));
              return;
            }
            fail();
            return;
          }
          resolve(result.data);
        } catch {
          fail();
        }
      });
    });
    req.on("error", fail);
    req.setTimeout(185_000, () => req.destroy());
    req.end(body);
  });
}

export async function listenByok(host: Host, root = tauriByokRoot(true)) {
  if (typeof host.path !== "string" || !host.path.startsWith("/") || !/^[a-f0-9]{64}$/.test(host.token)) throw new Error();
  const instructions = mcpInstructions();
  const http = new DapiHttpServer({
    host: MCP_HOST, port: MCP_PORT, path: MCP_PATH,
    createSession: () => {
      const session = new McpServer({ name: "diffusion", title: "Orbital Studio", version: host.version }, { instructions });
      serveCatalog(session, async (tool, args) => {
        const input = args as Record<string, unknown>;
        if (tool.name === "logs" && input.byok === true) {
          const diagnostics = await agentCall(host, { channel: "byok:diagnostics", data: null }) as string[];
          const jobs = await agentCall(host, { channel: "byok:jobs", data: null }) as { id: string; status: string; error?: { code: string } }[];
          return { entries: [], diagnostics: [...diagnostics, ...jobs.map(({ id, status, error }) =>
            error?.code === "submit-unknown"
              ? `${id} submit-unknown. Check the provider dashboard before trying again.`
              : `${id} ${status}`
          )] };
        }
        if (tool.name === "generate" && isByokProvider(input.provider)) {
          const { provider, output, ...generation } = input;
          const job = await agentCall(host, { channel: "byok:generate", data: { provider, input: generation, output: output ?? null } });
          return { job, saveTo: null };
        }
        if (tool.name === "job" && isByokJobId(input.id)) {
          const job = await agentCall(host, { channel: "byok:job", data: { id: input.id, ...(input.cancel === undefined ? {} : { cancel: input.cancel }) } });
          return { job, saveTo: null };
        }
        throw new DapiError("unsupported", "This private session handles BYOK jobs without Cloud fallback.");
      }, () => "byok");
      return session;
    },
  });
  const listener = http.listener;
  const socket = new ByokSocketServer({
    root,
    requestHandler: (req, res) => {
      if (req.headers.origin !== undefined) {
        res.writeHead(403).end();
        return;
      }
      listener(req, res);
    },
  });
  await socket.start();
  return { stop: async () => { http.stop(); await socket.stop(); } };
}
