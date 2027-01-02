/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export function blenderMcpConfig(options: { pid: string; edit?: boolean; command?: string; mcpBin?: string }): string | undefined {
  const pidText = options.pid.trim();
  const pid = Number(pidText);
  if (!/^\d+$/.test(pidText) || !Number.isInteger(pid) || pid < 1 || pid > 0xffffffff) return;

  const args = ["blender", "mcp", "--pid", String(pid)];
  if (options.edit) args.push("--edit");
  const mcpBin = options.mcpBin?.trim();
  if (mcpBin) args.push("--mcp-bin", mcpBin);
  return JSON.stringify({
    mcpServers: {
      "blender-review": { command: options.command?.trim() || "dapi", args },
    },
  }, null, 2);
}
