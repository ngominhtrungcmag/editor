import { start } from "./bootstrap.mjs";
import type { createByok } from "./byok";

let socket: Awaited<ReturnType<typeof import("./private-byok").listenByok>> | undefined;
let byok: ReturnType<typeof createByok> | undefined;
declare const ORBITAL_TAURI2_LEGACY_TEST: boolean;
const legacyTest = typeof ORBITAL_TAURI2_LEGACY_TEST !== "undefined" && ORBITAL_TAURI2_LEGACY_TEST;
let mcp: typeof import("./mcp") | undefined;

// The sidecar owns chat data and attachments for the signed-in OS user.
process.umask(0o077);

start(async (params: unknown) => {
  const { startChat } = await import("./chat");
  const { ClaudeHarness } = await import("../../../packages/agent-chat/src/host/claude");
  const { CodexHarness, LocalHarness } = await import("../../../packages/agent-chat/src/host/codex");
  const { AcpHarness, AntigravityHarness } = await import("../../../packages/agent-chat/src/host/antigravity");
  const { PiHarness } = await import("../../../packages/agent-chat/src/host/pi");
  return startChat(params, [
    new ClaudeHarness(), new CodexHarness(), new AntigravityHarness(),
    new AcpHarness("opencode2"), new PiHarness(), new LocalHarness(),
  ]);
}, async (method: string, params, callHost) => {
  if (legacyTest && method === "mcp.request") {
    mcp ??= await import("./mcp");
    return mcp.mcpRequest(params, callHost);
  }
  if (method === "desktop.byok-listen") {
    socket ??= await (await import("./private-byok")).listenByok(params);
    return { listening: true };
  }
  if (method === "desktop.byok") {
    byok ??= (await import("./byok")).createByok();
    return byok(params, callHost);
  }
  if (legacyTest && method === "desktop.settings") {
    const { desktopSettings } = await import("./settings");
    return desktopSettings(params);
  }
  throw new Error("Unknown agent host method");
}, async () => {
  await socket?.stop();
  socket = undefined;
  await mcp?.clearPreviews();
});
