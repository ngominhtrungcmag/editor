import { start } from "./bootstrap.mjs";
import type { createByok } from "./byok";

let socket: Awaited<ReturnType<typeof import("./private-byok").listenByok>> | undefined;
let byok: ReturnType<typeof createByok> | undefined;

type CallHost = Parameters<ReturnType<typeof createByok>>[1];

export function startAgentHost(
  dispatchOracle?: (method: string, params: unknown, callHost: CallHost) => Promise<unknown>,
  cleanupOracle?: () => Promise<void>,
) {
  // The sidecar owns chat data and attachments for the signed-in OS user.
  process.umask(0o077);
  start(startChat, async (method: string, params: unknown, callHost: CallHost) => {
    if (method === "desktop.byok-listen") {
      socket ??= await (await import("./private-byok")).listenByok(
        params as Parameters<typeof import("./private-byok").listenByok>[0],
      );
      return { listening: true };
    }
    if (method === "desktop.byok") {
      byok ??= (await import("./byok")).createByok();
      return byok(params as Parameters<typeof byok>[0], callHost);
    }
    if (dispatchOracle) return dispatchOracle(method, params, callHost);
    throw new Error("Unknown agent host method");
  }, async () => {
    await socket?.stop();
    socket = undefined;
    await cleanupOracle?.();
  });
}

async function startChat(params: unknown) {
  const { startChat: openChat } = await import("./chat");
  const { ClaudeHarness } = await import("../../../packages/agent-chat/src/host/claude");
  const { CodexHarness, LocalHarness } = await import("../../../packages/agent-chat/src/host/codex");
  const { AcpHarness, AntigravityHarness } = await import("../../../packages/agent-chat/src/host/antigravity");
  const { PiHarness } = await import("../../../packages/agent-chat/src/host/pi");
  return openChat(params, [
    new ClaudeHarness(), new CodexHarness(), new AntigravityHarness(),
    new AcpHarness("opencode2"), new PiHarness(), new LocalHarness(),
  ]);
}

if (import.meta.main) startAgentHost();
