import { start } from "../../apps/desktop-tauri/sidecar/bootstrap.mjs";
import { startChat } from "../../apps/desktop-tauri/sidecar/chat";
import { FakeHarness } from "../../packages/agent-chat/src/host/fake";

start((params: unknown) => startChat(params, [new FakeHarness({ tickMs: 20 })]));
