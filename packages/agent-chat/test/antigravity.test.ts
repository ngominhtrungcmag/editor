/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { AntigravityHarness, antigravityModels } from "../src/host/antigravity";
import { inheritedEnv } from "../src/host/env";

// A fake `agy acp`: NDJSON JSON-RPC, answers every method, streams one turn.
const FAKE = `
const rl = require("readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const update = (u) => send({ method: "session/update", params: { sessionId: "s1", update: u } });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ id: m.id, result: { agentInfo: { version: "1.5.27" } } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "s1", models: { availableModels: [{ modelId: "m-high", name: "M High" }], currentModelId: "m-high" } } });
  else if (m.method === "session/prompt") {
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hel" } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo" } });
    update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "ls", kind: "execute", rawInput: { command: "ls" } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", rawOutput: "ok" });
    send({ id: m.id, result: { stopReason: "end_turn" } });
  } else if (m.id !== undefined) send({ id: m.id, result: {} });
});
`;

describe("antigravityModels", () => {
  it("maps the session models and falls back to static ones", () => {
    expect(antigravityModels({ models: { availableModels: [{ modelId: "a", name: "A" }, {}], currentModelId: "a" } })).toEqual({
      models: [{ id: "a", label: "A" }],
      defaultModel: "a",
    });
    expect(antigravityModels({}).models.length).toBeGreaterThan(0);
  });
});

describe("AntigravityHarness over a fake ACP child", () => {
  const script = join(mkdtempSync(join(tmpdir(), "agy-")), "fake.js");
  writeFileSync(script, FAKE);
  const harness = new AntigravityHarness({ binary: process.execPath, args: [script] });
  const env = inheritedEnv();

  it("probes models and version", async () => {
    const info = await harness.probe(env, new AbortController().signal);
    expect(info).toMatchObject({ id: "antigravity", status: "ready", version: "1.5.27", defaultModel: "m-high" });
  });

  it("runs a turn and maps updates to items", async () => {
    const events: any[] = [];
    const emit = (event: any) => events.push(event);
    const session = await harness.open({ cwd: tmpdir(), model: "m-high", mcp: null, env, emit });
    expect(session.resume).toEqual({ antigravity: { sessionId: "s1" } });
    const outcome = await session.send("hi", { model: "m-high" }, emit);
    await session.close();
    expect(outcome).toEqual({ status: "completed" });
    const text = events.filter((e) => e.type === "item.delta").map((e) => e.text).join("");
    expect(text).toBe("hmhello");
    expect(events.find((e) => e.type === "item.completed")?.item).toMatchObject({ kind: "tool", status: "done", output: "ok" });
  });
});
