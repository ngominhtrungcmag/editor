import { start } from "../../apps/desktop-tauri2/sidecar/bootstrap.mjs";
import { startChat } from "../../apps/desktop-tauri2/sidecar/chat";
import { FakeHarness } from "../../packages/agent-chat/src/host/fake";

start((params: unknown) => startChat(params, [new FakeHarness({ tickMs: 20 })]));
