/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { inheritedEnv, resolveBinary } from "../src/host/env";
import { PiHarness, piUsage } from "../src/host/pi";
import type { ChatEvent } from "../src/protocol";

const env = inheritedEnv();

it("maps Pi message usage to the shared usage shape", () => {
  expect(piUsage({ message: { usage: { input: 100, output: 25, cacheRead: 40, cacheWrite: 7 } } })).toEqual({
    context: 172,
    input: 107,
    cached: 40,
    output: 25,
  });
});

it("does not assume ephemeral Pi can reuse review images across sends", async () => {
  // open resolves the executable path but is lazy: no CLI or provider is started.
  const session = await new PiHarness().open({ cwd: tmpdir(), model: "mock", mcp: null, textOnly: true,
    env: { env: { DIFFUSION_PI_PATH: process.execPath }, extraDirs: [] }, emit: () => {} });
  expect(session.retainsReviewContext).not.toBe(true);
  await session.close();
});

it.skipIf(!resolveBinary("pi", env))("Pi discovers models, resumes a project and interrupts a turn", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "orbital-pi-"));
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(body);
    const choices = [{ index: 0, delta: { role: "assistant", content: "mock reply" }, finish_reason: "stop" }];
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end("data: " + JSON.stringify({ choices }) + "\n\ndata: [DONE]\n\n");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test port");
    const mock = { baseUrl: "http://127.0.0.1:" + address.port, api: "openai-completions", apiKey: "fake", models: [{ id: "test", reasoning: true, input: ["text", "image"] }, { id: "plain" }] };
    writeFileSync(join(cwd, "models.json"), JSON.stringify({ providers: { mock } }));
    const harness = new PiHarness();
    const isolated = { ...env, env: { PATH: env.env.PATH, HOME: cwd, PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: "1", DIFFUSION_PI_PATH: resolveBinary("pi", env)! } };
    const info = await harness.probe(isolated, new AbortController().signal);
    const model = "mock/test";
    expect(info.models.find(m => m.id === model)?.efforts).toContain("high");
    expect(info.models.find(m => m.id === "mock/plain")?.efforts).toBeUndefined();
    const events: ChatEvent[] = [];
    const emit = (event: ChatEvent) => events.push(event);
    const options = { cwd, model, env: isolated, emit, mcp: null };
    const first = await harness.open(options);
    expect(await first.send("first prompt", { model, effort: "high" }, emit)).toEqual({ status: "completed" });
    expect(JSON.parse(requests[0]).reasoning_effort).toBe("high");
    expect(events).toContainEqual({ type: "item.completed", item: expect.objectContaining({ text: "mock reply" }) });
    const next = await harness.open({ ...options, resume: first.resume });
    expect(await next.send("second prompt", { model }, emit)).toEqual({ status: "completed" });
    expect(requests[1]).toContain("first prompt");
    const review = await harness.open({ ...options, textOnly: true });
    // A real picture: Pi drops one it cannot decode, and still completes the turn.
    const png = readFileSync(new URL("./fixtures/review/centre.png", import.meta.url)).toString("base64");
    expect(await review.send("look", { model, images: [png] }, emit)).toEqual({ status: "completed" });
    expect(requests[2]).toContain("data:image/png;base64," + png);
    const pending = next.send("cancel", { model }, emit);
    await next.interrupt();
    expect(await pending).toEqual({ status: "interrupted" });
  } finally {
    server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 15000);
