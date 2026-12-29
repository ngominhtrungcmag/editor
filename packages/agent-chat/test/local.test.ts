/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CodexHarness, LocalHarness, parseLocalModel, spawnArgs } from "../src/host/codex";
import { inheritedEnv } from "../src/host/env";

// A fake `codex app-server`: logs its argv and the thread/start params, answers the rest.
const dir = mkdtempSync(join(tmpdir(), "local-"));
const log = join(dir, "log.json");
const bin = join(dir, "codex");
writeFileSync(
  bin,
  `#!/usr/bin/env node
const fs = require("fs");
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2) }));
const rl = require("readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ id: m.id, result: { userAgent: "codex/0.175.0" } });
  else if (m.method === "thread/start" || m.method === "thread/resume") {
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), method: m.method, params: m.params }));
    send({ id: m.id, result: { thread: { id: "th1" } } });
  } else if (m.method === "turn/start") {
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(m.params));
    send({ id: m.id, result: {} });
    send({ method: "turn/completed", params: { threadId: "th1", turn: { status: "completed" } } });
  } else if (m.id !== undefined) send({ id: m.id, result: {} });
});
`,
);
chmodSync(bin, 0o755);
const env = { ...inheritedEnv(), env: { ...inheritedEnv().env, DIFFUSION_CODEX_PATH: bin } };
const noCodex = { ...inheritedEnv(), env: { ...inheritedEnv().env, DIFFUSION_CODEX_PATH: "", PATH: "/nonexistent" }, extraDirs: [] };

const serve = (routes: Record<string, unknown>) =>
  vi.stubGlobal("fetch", async (url: string) => {
    const hit = Object.entries(routes).find(([key]) => String(url).startsWith(key));
    if (!hit) throw new Error("ECONNREFUSED");
    return { ok: true, json: async () => hit[1] };
  });
const OLLAMA = { "http://127.0.0.1:11434/api/tags": { models: [{ name: "qwen3-coder:30b" }] } };
const LMS = { "http://127.0.0.1:1234/v1/models": { data: [{ id: "gpt-oss-20b" }] } };

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OLLAMA_HOST;
});

it.each([new LocalHarness(), new CodexHarness()])("carries inline images to $id", async harness => {
  const model = harness.id === "local" ? "ollama/eye" : "eye";
  const session = await harness.open({ model, env, cwd: dir, mcp: null, textOnly: true, emit() {} });
  try {
    await session.send("look", { model, images: ["YWJj"] }, () => {});
    expect(JSON.parse(readFileSync(log, "utf8"))).toMatchObject({ model: "eye", input: [
      { type: "text", text: "look" }, { type: "image", url: "data:image/png;base64,YWJj" },
    ] });
  } finally {
    await session.close();
  }
});

describe("parseLocalModel", () => {
  it("splits the provider prefix", () => {
    expect(parseLocalModel("ollama/qwen3:8b")).toEqual({ provider: "ollama", name: "qwen3:8b" });
    expect(parseLocalModel("lmstudio/org/model")).toEqual({ provider: "lmstudio", name: "org/model" });
    expect(parseLocalModel("gpt-6")).toBeNull();
  });
});

describe("spawnArgs", () => {
  it("adds model_provider only for a local provider", () => {
    expect(spawnArgs("http://x/mcp", "ollama")).toContain('model_provider="ollama"');
    expect(spawnArgs(null, "lmstudio")).toContain('model_provider="lmstudio"');
    expect(spawnArgs(null).join(" ")).not.toContain("model_provider");
  });

  it("sets the compaction limit only when on, for Codex's own models", () => {
    expect(spawnArgs(null).join(" ")).not.toContain("compact");
    expect(spawnArgs(null, undefined, true)).toContain("model_auto_compact_token_limit=150000");
    expect(spawnArgs(null, "ollama", true).join(" ")).not.toContain("compact");
  });
});

describe("LocalHarness.probe", () => {
  const probe = (e = env) => new LocalHarness().probe(e, new AbortController().signal);

  it("needs the Codex CLI", async () => {
    expect(await probe(noCodex)).toMatchObject({ status: "not-installed", detail: "Needs the Codex CLI" });
  });

  it("asks to start a server when none answers", async () => {
    serve({});
    expect(await probe()).toMatchObject({ status: "error", detail: "Start Ollama or LM Studio", models: [] });
  });

  it("lists one or both servers' models", async () => {
    serve(OLLAMA);
    expect((await probe()).models).toEqual([{ id: "ollama/qwen3-coder:30b", label: "qwen3-coder:30b · Ollama" }]);
    serve({ ...OLLAMA, ...LMS });
    const both = await probe();
    expect(both.status).toBe("ready");
    expect(both.models.map((m) => m.id)).toEqual(["ollama/qwen3-coder:30b", "lmstudio/gpt-oss-20b"]);
    expect(both.models.every((m) => !("efforts" in m))).toBe(true);
    expect(both.detail).toMatch(/supports tools/);
  });

  it("respects OLLAMA_HOST", async () => {
    process.env.OLLAMA_HOST = "10.0.0.5:9999";
    serve({ "http://10.0.0.5:9999/api/tags": { models: [{ name: "m" }] } });
    expect((await probe()).models[0]!.id).toBe("ollama/m");
  });
});

describe("LocalHarness sessions", () => {
  const open = (model: string, resume?: { local: { threadId: string } }) =>
    new LocalHarness().open({ cwd: dir, model, resume, mcp: null, env, emit: () => {} });

  it("spawns with the provider, sends the bare model, and resumes by thread id", async () => {
    const session = await open("lmstudio/gpt-oss-20b");
    const first = JSON.parse(readFileSync(log, "utf8"));
    expect(first.argv).toContain('model_provider="lmstudio"');
    expect(first).toMatchObject({ method: "thread/start", params: { model: "gpt-oss-20b" } });
    expect(session.resume).toEqual({ local: { threadId: "th1" } });
    await session.close();

    const resumed = await open("ollama/qwen3:8b", { local: { threadId: "old" } });
    expect(JSON.parse(readFileSync(log, "utf8"))).toMatchObject({ method: "thread/resume", params: { threadId: "old", model: "qwen3:8b" } });
    await resumed.close();
  });

  it("refuses a model of the other provider mid-chat", async () => {
    const session = await open("ollama/qwen3:8b");
    const events: unknown[] = [];
    const outcome = await session.send("hi", { model: "lmstudio/gpt-oss-20b" }, (e) => events.push(e));
    expect(outcome).toMatchObject({ status: "failed", error: expect.stringContaining("Ollama") });
    expect(events).toHaveLength(1);
    await session.close();
  });
});
