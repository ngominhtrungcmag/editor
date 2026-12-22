/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Where the app serves MCP over Streamable HTTP: a fixed loopback port, so
// the URL is the same on every machine and can be written into an agent's
// config once. 3274 spells "dapi" on a phone keypad. Loopback only; no token
// — the server checks the Host header, which is what keeps browser pages
// out, and anything else running as the user can already reach the app.
export const MCP_HOST = "127.0.0.1";
export const MCP_PORT = 3274;
export const MCP_BETA_PORT = 3275;
export const MCP_PATH = "/mcp";

/** Builds the loopback MCP URL for a channel-specific server port. */
export function mcpUrl(port: number = MCP_PORT): string {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new RangeError(`Invalid MCP port: ${port}`);
  }
  return `http://${MCP_HOST}:${port}${MCP_PATH}`;
}

export const MCP_URL = mcpUrl();
