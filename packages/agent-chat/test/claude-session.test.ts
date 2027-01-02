/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";

import type { Options } from "@anthropic-ai/claude-agent-sdk";

type FakeQuery = { options: Options; setModel: ReturnType<typeof vi.fn>; applyFlagSettings: ReturnType<typeof vi.fn> };
const inputs: unknown[] = [];
const queries = vi.hoisted(() => [] as FakeQuery[]);
/** What the CLI streams before the next result. */
const stream = vi.hoisted(() => [] as unknown[]);

// Each user message the session queues is answered with a successful result.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Options }) => {
    const input = prompt[Symbol.asyncIterator]();
    let stop!: () => void;
    const closed = new Promise<IteratorResult<unknown>>((resolve) => (stop = () => resolve({ value: undefined, done: true })));
    const q = {
      options,
      setModel: vi.fn(async () => {}),
      applyFlagSettings: vi.fn(async () => {}),
      close: vi.fn(() => stop()),
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          if (stream.length) return { value: stream.shift(), done: false };
          const next = await Promise.race([input.next(), closed]);
          if (!next.done) inputs.push(next.value);
          return next.done ? next : { value: { type: "result", subtype: "success", is_error: false, result: "" }, done: false };
        },
      }),
    };
    queries.push(q);
    return q;
  },
}));

import { ClaudeHarness } from "../src/host/claude";
import type { ChatEvent } from "../src/protocol";

// /bin/sh stands in for the binary: the SDK is mocked, nothing runs it.
const open = (effort?: string) =>
  new ClaudeHarness().open({
    cwd: "/tmp",
    model: "opus",
    ...(effort ? { effort } : {}),
    mcp: null,
    env: { env: { DIFFUSION_CLAUDE_PATH: "/bin/sh" }, extraDirs: [] },
    emit: () => {},
  });

describe("Claude session context", () => {
  it("sends PNG blocks in the SDK user message", async () => {
    const session = await open();
    expect(session.retainsReviewContext).toBe(false);
    await session.send("look", { model: "opus", images: ["YWJj"] }, () => {});
    expect(inputs.at(-1)).toMatchObject({ message: { content: [
      { type: "text", text: "look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } },
    ] } });
    expect(session.retainsReviewContext).toBe(true);
    await session.close();
    expect(session.retainsReviewContext).toBe(false);
  });

  it("turns auto-compaction off unless asked for", async () => {
    await (await open()).send("one", { model: "opus" }, () => {});
    const env = queries.at(-1)!.options.env!;
    expect(env.DISABLE_AUTO_COMPACT).toBe("1");
    expect(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined();
  });

  it("sets the compaction window when on, unless the user exported one", async () => {
    for (const [own, expected] of [[{}, "150000"], [{ CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000" }, "300000"]] as const) {
      const session = await new ClaudeHarness().open({ cwd: "/tmp", model: "opus", mcp: null, autoCompact: true, emit: () => {}, env: { env: { DIFFUSION_CLAUDE_PATH: "/bin/sh", ...own }, extraDirs: [] } });
      await session.send("one", { model: "opus" }, () => {});
      expect(queries.at(-1)!.options.env!.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe(expected);
      expect(queries.at(-1)!.options.env!.DISABLE_AUTO_COMPACT).toBeUndefined();
      await session.close();
    }
  });

  it("reports each request's tokens and a compaction", async () => {
    const session = await open();
    const events: ChatEvent[] = [];
    stream.push(
      { type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 } } } },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "message_delta", usage: { output_tokens: 20 } } },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "message_delta", usage: { output_tokens: 20 } } },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "message_delta", usage: { output_tokens: 25 } } },
      { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 150_000, post_tokens: 10_000 } },
    );
    await session.send("one", { model: "opus" }, (event) => events.push(event));
    expect(session.retainsReviewContext).toBe(false);
    expect(events.filter((event) => event.type === "usage").map((event) => event.usage)).toEqual([
      { context: 1125, input: 105, cached: 1000, output: 20 },
      { context: 1130, input: 0, cached: 0, output: 5 },
      { context: 10_000, input: 0, cached: 0, output: 0 },
    ]);
    expect(events).toContainEqual(expect.objectContaining({ item: expect.objectContaining({ kind: "notice", text: "Context compacted: 150K → 10K tokens" }) }));
    await session.close();
  });
});

describe("Claude session effort", () => {
  it("passes the effort in Options and changes it with applyFlagSettings", async () => {
    const session = await open("high");
    expect(await session.send("one", { model: "opus", effort: "high" }, () => {})).toEqual({ status: "completed" });
    const q = queries.at(-1)!;
    expect(q.options.effort).toBe("high");

    await session.send("two", { model: "opus", effort: "low" }, () => {});
    expect(q.applyFlagSettings).toHaveBeenLastCalledWith({ effortLevel: "low" });

    await session.send("three", { model: "opus" }, () => {});
    expect(q.applyFlagSettings).toHaveBeenLastCalledWith({ effortLevel: null });

    await session.send("four", { model: "opus" }, () => {});
    expect(q.applyFlagSettings).toHaveBeenCalledTimes(2);
    expect(queries.at(-1)).toBe(q);
    await session.close();
  });

  it("opens a text-only session with no tools and nothing saved", async () => {
    const session = await new ClaudeHarness().open({
      cwd: "/tmp", model: "opus", mcp: null, textOnly: true, instructions: "Rewrite",
      env: { env: { DIFFUSION_CLAUDE_PATH: "/bin/sh" }, extraDirs: [] }, emit: () => {},
    });
    await session.send("one", { model: "opus" }, () => {});
    expect(queries.at(-1)!.options).toMatchObject({ tools: [], strictMcpConfig: true, persistSession: false, permissionMode: "default", systemPrompt: "Rewrite" });
    await session.close();
  });

  it("opens without an effort on Default", async () => {
    const session = await open();
    await session.send("one", { model: "opus" }, () => {});
    expect(queries.at(-1)!.options).not.toHaveProperty("effort");
    await session.close();
  });
});
