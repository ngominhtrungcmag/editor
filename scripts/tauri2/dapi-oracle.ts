/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { startAgentHost } from "../../apps/desktop-tauri2/sidecar/main";

let mcp: typeof import("../../apps/desktop-tauri2/sidecar/mcp") | undefined;

startAgentHost(async (method, params, callHost) => {
  if (method === "mcp.request") {
    mcp ??= await import("../../apps/desktop-tauri2/sidecar/mcp");
    return mcp.mcpRequest(params as Parameters<typeof mcp.mcpRequest>[0], callHost);
  }
  if (method === "desktop.settings") {
    const { desktopSettings } = await import("../../apps/desktop-tauri2/sidecar/settings");
    return desktopSettings(params as Parameters<typeof desktopSettings>[0]);
  }
  throw new Error("Unknown agent host method");
}, async () => {
  await mcp?.clearPreviews();
});
