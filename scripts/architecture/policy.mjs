/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** Reviewed first-party edges. A new edge or workspace requires changing this
 * file and explaining the reason in code review, rather than an inline ignore. */
export const layerEdges = {
  "apps/cli": ["packages/dapi"],
  "apps/desktop": ["packages/agent-chat", "packages/ai-providers", "packages/dapi", "packages/jsx", "packages/desktop-host", "packages/assets"],
  "apps/web": ["packages/agent-chat", "packages/assets", "packages/dapi", "packages/encoder", "packages/jsx", "packages/koota-solid", "packages/reconciler", "packages/runtime", "packages/sam2", "packages/desktop-host"],
  "packages/agent-chat": ["packages/dapi"],
  "packages/agent-runtime": [],
  "packages/ai-providers": [],
  "packages/assets": [],
  "packages/dapi": ["packages/ai-providers", "packages/jsx"],
  "packages/desktop-host": ["packages/dapi", "packages/ai-providers", "packages/jsx"],
  "packages/encoder": ["packages/runtime"],
  "packages/jsx": [],
  "packages/koota-solid": [],
  "packages/reconciler": ["packages/assets", "packages/jsx", "packages/runtime"],
  "packages/runtime": ["packages/assets", "packages/jsx"],
  "packages/sam2": [],
  "packages/screenplay": [],
  "packages/timeline-ir": [],
};

// Non-workspace upstream contracts used by both layers; these are not host APIs.
// Existing Node-host clients/transports. Renderer callers use the browser-safe
// agent-chat client or typed DAPI protocol instead of native SDKs/transports.
export const hostOnlyDependencies = [
  "electron", "@electron/", "@anthropic-ai/claude-agent-sdk", "ws",
  "@modelcontextprotocol/sdk", "node-pty", "better-sqlite3",
];
export const externalContractUsers = new Set(["apps/web", "apps/desktop", "packages/dapi"]);
const browserPackages = new Set([
  "packages/assets", "packages/encoder", "packages/jsx", "packages/koota-solid",
  "packages/reconciler", "packages/runtime", "packages/sam2", "packages/screenplay",
  "packages/timeline-ir",
]);
export function layer(path) {
  const parts = path.split("/");
  return parts.length >= 2 && ["apps", "packages"].includes(parts[0])
    ? parts.slice(0, 2).join("/") : null;
}
export function browserSafe(path) {
  const owner = layer(path);
  if (path.startsWith("apps/web/src/") || browserPackages.has(owner)) return true;
  // Existing pure implementation imported by one renderer handler. Keep its
  // source browser-safe and narrowly pin the importer below, rather than moving
  // production code without full workspace/build validation.
  if (path === "apps/desktop/src/voicestudio/semantic-listen.ts") return true;
  if (owner === "packages/agent-chat") return path.startsWith("packages/agent-chat/src/") && !path.startsWith("packages/agent-chat/src/host/") && path !== "packages/agent-chat/src/bin.ts";
  if (owner === "packages/dapi") return path.startsWith("packages/dapi/src/") && !path.startsWith("packages/dapi/src/byok-socket.");
  if (owner === "packages/ai-providers") return /^packages\/ai-providers\/src\/(?:catalog|source)\.[cm]?[jt]s$/.test(path);
  if (owner === "packages/desktop-host") return /^packages\/desktop-host\/src\/(?:main-channels|edit-types)\.[cm]?[jt]s$/.test(path);
  return false;
}

// Explicit transitional exception. Runtime imports out of the pure helper
// remain forbidden; the one host speech import is types only.
export const browserHelper = "apps/desktop/src/voicestudio/semantic-listen.ts";
export const browserHelperImporter = "apps/web/src/dapi/handlers/semantic-listen.ts";
export const browserHelperTypes = "apps/desktop/src/voicestudio/speech.ts";

export const mainContract = "packages/desktop-host/src/main-channels.ts";
export const mainContractAlias = "apps/desktop/src/main-channels.ts";
export const dapiContract = "packages/dapi/src/ipc.ts";
export const rendererMainBridge = "apps/web/src/lib/ipc.ts";
export const rendererDapiBridge = "apps/web/src/dapi/bridge.ts";
export const preload = "apps/desktop/src/preload.ts";
export const mainBridge = "apps/desktop/src/main-manager.ts";
export const hostDapiBridge = "apps/desktop/src/dapi/renderer-calls.ts";

// Changing a low-level wire is a deliberate compatibility decision.
export const mainWire = { REQUEST: "main:request", RESPONSE: "main:response", EVENT: "main:event" };
export const dapiWire = { CALL: "dapi:call", CANCEL: "dapi:cancel", REPLY: "dapi:reply", READY: "dapi:ready", PROGRESS: "dapi:progress" };
export const toMain = ["MAIN_WIRE.REQUEST", "DAPI_WIRE.REPLY", "DAPI_WIRE.READY", "DAPI_WIRE.PROGRESS"];
export const toRenderer = ["MAIN_WIRE.RESPONSE", "MAIN_WIRE.EVENT", "DAPI_WIRE.CALL", "DAPI_WIRE.CANCEL"];
export const bridgeMethods = ["getPathForFile", "platform", "send", "on"];
export const projectBoundaryFiles = [
  "apps/desktop/src/projects.ts", "apps/desktop/src/project-file.ts", "apps/desktop/src/open-projects.ts",
];
export function projectCoordinator(path) {
  return projectBoundaryFiles.includes(path) || path.startsWith("apps/web/src/projects/");
}
export function privilegedProjectTarget(path) {
  return path && (path.startsWith("packages/agent-chat/src/host/") ||
    path.startsWith("packages/agent-runtime/") ||
    (path.startsWith("packages/ai-providers/src/") && !browserSafe(path)) ||
    /^apps\/desktop\/src\/(?:credentials|ai-providers|agent-chat|acp-installer|production\/reviewer)(?:[/.]|$)/.test(path) ||
    /^packages\/desktop-host\/src\/(?:ai-providers|dapi\/byok-socket)(?:[/.]|$)/.test(path) ||
    /^apps\/web\/src\/(?:agent-chat|engine\/generate|dapi\/handlers\/generate)(?:[/.]|$)/.test(path));
}
export const evaluatedModuleNames = ["solid-js", "solid-js/store", "@orbital/jsx", "@diffusionstudio/jsx"];
