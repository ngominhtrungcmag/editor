/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { AcpHarness, AntigravityHarness, acpUsage, antigravityModels } from "../src/host/antigravity";
import { inheritedEnv } from "../src/host/env";

// A fake `agy acp`: NDJSON JSON-RPC, answers every method, streams one turn.
const FAKE = `
const openCode = process.argv[2] === "opencode2";
let selected = false;
let effort = "default";
const effortConfig = () => ({ id: "effort", currentValue: effort,
  options: [{ value: "default", name: "Default" }, { value: selected ? "high" : "low", name: "Level" }] });
const rl = require("readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const update = (u) => send({ method: "session/update", params: { sessionId: "s1", update: u } });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ id: m.id, result: { agentCapabilities: { promptCapabilities: { image: !openCode } }, agentInfo: { version: "1.5.27" } } });
  else if (openCode && m.method === "session/new") send({ id: m.id, result: {
    sessionId: "oc", configOptions: [{ id: "model", currentValue: "a", options: [{ value: "a", name: "A" }, { value: "b", name: "B" }] }, effortConfig()]
  } });
  else if (m.method === "session/set_config_option" && m.params.configId === "model" && m.params.value === "b") {
    selected = true;
    send({ id: m.id, result: { configOptions: [effortConfig()] } });
  }
  else if (m.method === "session/set_config_option" && m.params.configId === "effort") {
    effort = m.params.value;
    send({ id: m.id, result: { configOptions: [effortConfig()] } });
  }
  else if (m.method === "session/prompt" && openCode && (!selected || m.params.prompt[0].text !== effort)) send({ id: m.id, error: { code: -1, message: "wrong model" } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "s1", models: { availableModels: [{ modelId: "m-high", name: "M High" }], currentModelId: "m-high" } } });
  else if (m.method === "session/prompt") {
    if (m.params.prompt[0].text === "hi") {
      const image = m.params.prompt[1];
      if (image?.type !== "image" || image.mimeType !== "image/png" || image.data !== "YWJj") return process.exit(1);
    }
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hel" } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo" } });
    update({ sessionUpdate: "usage_update", usage: { used: 1200, size: 8000 } });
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

describe("ACP usage updates", () => {
  it("maps an ACP usage_update to the shared usage shape", () => {
    expect(acpUsage({ sessionUpdate: "usage_update", usage: { used: 1200, size: 8000 } })).toEqual({
      context: 1200,
      input: 0,
      cached: 0,
      output: 0,
    });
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
    const outcome = await session.send("hi", { model: "m-high", images: ["YWJj"] }, emit);
    await session.close();
    expect(outcome).toEqual({ status: "completed" });
    const text = events.filter((e) => e.type === "item.delta").map((e) => e.text).join("");
    expect(text).toBe("hmhello");
    expect(events).toContainEqual({ type: "usage", usage: { context: 1200, input: 0, cached: 0, output: 0 } });
    expect(events.find((e) => e.type === "item.completed")?.item).toMatchObject({ kind: "tool", status: "done", output: "ok" });
  });
});

it("uses OpenCode 2 config options for model discovery and switching over ACP", async () => {
  const script = join(mkdtempSync(join(tmpdir(), "opencode2-")), "fake.cjs");
  writeFileSync(script, FAKE);
  const harness = new AcpHarness("opencode2", { binary: process.execPath, args: [script, "opencode2"] });
  const env = inheritedEnv();
  const info = await harness.probe(env, new AbortController().signal);
  expect(info).toMatchObject({ id: "opencode2", label: "OpenCode 2", defaultModel: "a", models: [{ id: "a", efforts: ["low"] }, { id: "b" }] });
  expect(info.models?.find((model) => model.id === "b")?.efforts).toBeUndefined();
  const session = await harness.open({ cwd: tmpdir(), env, mcp: null, model: "b", emit() {} });
  try {
    expect(await session.send("default", { model: "b", images: ["YWJj"] }, () => {})).toMatchObject({ reason: "no-vision" });
    expect(session.resume).toEqual({ opencode2: { sessionId: "oc" } });
    expect(await session.send("high", { model: "b", effort: "high" }, () => {})).toEqual({ status: "completed" });
    expect(await session.send("default", { model: "b" }, () => {})).toEqual({ status: "completed" });
  } finally {
    await session.close();
  }
});


it.skipIf(process.platform === "win32")("rejects OpenCode 1 before starting ACP", async () => {
  const binary = join(mkdtempSync(join(tmpdir(), "old-opencode-")), "opencode");
  writeFileSync(binary, "#!/bin/sh\necho 1.9.0\n", { mode: 0o755 });
  const env = { env: { DIFFUSION_OPENCODE2_PATH: binary }, extraDirs: [] };
  const info = await new AcpHarness("opencode2").probe(env, new AbortController().signal);
  expect(info.status).toBe("not-installed");
});
