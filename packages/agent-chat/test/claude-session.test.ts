/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";

import type { Options } from "@anthropic-ai/claude-agent-sdk";

type FakeQuery = { options: Options; setModel: ReturnType<typeof vi.fn>; applyFlagSettings: ReturnType<typeof vi.fn> };
const queries = vi.hoisted(() => [] as FakeQuery[]);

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
          const next = await Promise.race([input.next(), closed]);
          return next.done ? next : { value: { type: "result", subtype: "success", is_error: false, result: "" }, done: false };
        },
      }),
    };
    queries.push(q);
    return q;
  },
}));

import { ClaudeHarness } from "../src/host/claude";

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
