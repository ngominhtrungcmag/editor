/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { ReviewRequest } from "@orbital/dapi";

const fork = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ app: { getAppPath: () => "/fixture" }, utilityProcess: { fork } }));
vi.mock("./mcp-install", () => ({ dapiBinary: () => null }));
import { agentChatEndpoint, agentChatReview, configureAgentChat, stopAgentChat } from "./agent-chat";

it.each(["cancel", "host exit"])("keeps only this job's last numeric usage on %s", async mode => {
  const proc = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
  fork.mockReturnValue(proc);
  configureAgentChat({ dataDir: "/fixture", mcpUrl: null, instructions: "", version: "test" });
  const ready = agentChatEndpoint();
  proc.emit("message", { type: "listening", url: "ws://localhost/fixture" });
  await ready;
  const controller = new AbortController();
  try {
    const result = agentChatReview({} as ReviewRequest, undefined, controller.signal);
    await vi.waitFor(() => expect(proc.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "review" })));
    const { id } = proc.postMessage.mock.calls[0]![0] as { id: string };
    proc.emit("message", { type: "reviewUsage", id, usage: { inputTokens: 4 } });
    proc.emit("message", { type: "reviewUsage", id, usage: { inputTokens: 9 } });
    proc.emit("message", { type: "reviewUsage", id: "other", usage: { inputTokens: 100 } });
    if (mode === "cancel") controller.abort();
    else proc.emit("exit", 1);
    expect(await result).toMatchObject({ status: "failed", reason: mode === "cancel" ? "canceled" : "unavailable", usage: { inputTokens: 9, partial: true } });
  } finally {
    stopAgentChat();
    proc.emit("exit", 0);
  }
});
