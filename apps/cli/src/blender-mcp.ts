/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { CLI_EXIT_CODES, CliInputError } from "./contract";

type BlenderMcpOptions = { pid: string; edit?: boolean; mcpBin?: string; signal?: AbortSignal };

export function blenderMcpInvocation(options: BlenderMcpOptions, env: NodeJS.ProcessEnv = process.env) {
  const pid = Number(options.pid);
  if (!/^\d+$/.test(options.pid) || !Number.isInteger(pid) || pid < 1 || pid > 0xffffffff) {
    throw new CliInputError("Pass a positive Blender process ID with --pid.", "BLENDER_MCP_INVALID_PID");
  }

  const binary = options.mcpBin ?? env.ORBITAL_BLENDER_MCP_BIN;
  const args = ["--pid", String(pid), "--exec", "off"];
  if (!options.edit) args.push("--read-only");

  // Prevent inherited upstream settings from switching the target or policy.
  const upstreamSettings = new Set(["BMCP_CONNECT", "BMCP_TOKEN", "BMCP_TCP_LISTEN", "BMCP_EXEC", "BMCP_READ_ONLY"]);
  const localEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !upstreamSettings.has(key.toUpperCase())));
  return { command: binary ? resolve(binary) : "rust-blender-mcp", args, env: localEnv };
}

export async function runBlenderMcp(options: BlenderMcpOptions): Promise<number> {
  const { command, args, env } = blenderMcpInvocation(options);
  if (options.signal?.aborted) return CLI_EXIT_CODES.CANCELLED;

  return new Promise((resolveExit, reject) => {
    // MCP owns stdin and stdout. Passing the descriptors through also lets the
    // child see EOF directly when the client disconnects.
    const child = spawn(command, args, { env, stdio: "inherit", shell: false, windowsHide: true });
    const abort = () => child.kill();
    const cleanup = () => options.signal?.removeEventListener("abort", abort);
    options.signal?.addEventListener("abort", abort, { once: true });
    child.once("error", (error: NodeJS.ErrnoException) => {
      cleanup();
      reject(error.code === "ENOENT"
        ? new CliInputError("rust-blender-mcp executable not found. Set ORBITAL_BLENDER_MCP_BIN or pass --mcp-bin.", "BLENDER_MCP_MISSING")
        : error);
    });
    child.once("close", (code) => {
      cleanup();
      resolveExit(options.signal?.aborted ? CLI_EXIT_CODES.CANCELLED : code ?? 1);
    });
  });
}
