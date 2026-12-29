// SPDX-License-Identifier: MPL-2.0
import { expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { authorTrace, authorUsage, commandLine, toolsFor } from "./author.mjs";

const after = (args, flag) => args[args.indexOf(flag) + 1];

it("gives Claude only the file tools and the arm's MCP tools", () => {
  const args = commandLine({ harness: "claude", model: "sonnet", effort: "low", arm: "complete", url: "http://127.0.0.1:3431/mcp", instructions: "rules", images: "/tmp/app" });
  expect(args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--add-dir"))).toEqual(["mcp__film__production", "mcp__film__shot"]);
  expect(after(args, "--tools")).toBe("Read,Edit,Write,Glob,Grep");
  expect(after(args, "--setting-sources")).toBe("");
  expect(args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--restricted", "--max-turns"]));
});

it("gives the no-harness arm no MCP server and no extra folder", () => {
  const args = commandLine({ harness: "claude", model: "sonnet", effort: "low", arm: "no-harness", instructions: "rules", images: "/tmp/app" });
  expect(args).not.toContain("--allowedTools");
  expect(args).not.toContain("--add-dir");
  expect(after(args, "--mcp-config")).toBe('{"mcpServers":{}}');
});

it("runs OpenCode in a private service using the requested model variant", () => {
  const options = { harness: "opencode", model: "provider/model", effort: "high" };
  const flags = ["--archived", "--format", "json", "--model", "provider/model#high"];
  expect(commandLine(options)).toEqual(["run", "--standalone", ...flags]);
  const server = "http://127.0.0.1:3432";
  expect(commandLine({ ...options, server })).toEqual(["run", "--server", server, ...flags]);
});

it("records OpenCode tokens and leaves cost unknown when the provider has no price", () => {
  const step = (input, output, read, write, reasoning) => ({ type: "step_finish", part: { cost: 0, tokens: { input, output, cache: { read, write }, reasoning } } });
  expect(authorUsage("opencode", [step(10, 5, 8, 3, 4), step(20, 10, 9, 2, 1)])).toEqual({
    tokens: 67, costUsd: null,
    usage: { inputTokens: 30, outputTokens: 15, cachedInputTokens: 17, cacheCreationInputTokens: 5, reasoningTokens: 5 },
  });
});

it("answers discovery and calls with only the complete arm's MCP tools", async () => {
  const server = await toolsFor({ arm: "complete", dir: "/fixture", plan: { shots: [] }, signal: new AbortController().signal, record: async () => {},
    client: { production: async args => ({ state: "SHOTS", ...args }) } });
  const client = new Client({ name: "film-benchmark-test", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url)));
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(["production", "shot"]);
    const result = await client.callTool({ name: "production", arguments: { operation: "status" } });
    expect(result.content).toEqual([{ type: "text", text: '{"state":"SHOTS","operation":"status","dir":"/fixture","images":[]}' }]);
  } finally {
    try { await client.close(); } finally { await server.close(); }
  }
});

it("lists the agent's own MCP calls in order with their failures", () => {
  const use = (id, name, input) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
  const events = [use("1", "mcp__film__shot", { operation: "render" }), use("2", "Read", {}), use("3", "mcp__film__production", { operation: "status" }),
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "3", is_error: true }] } },
    { type: "result", result: "done", num_turns: 4, permission_denials: [{ tool_name: "Bash" }] }];
  expect(authorTrace(events)).toEqual({
    calls: [{ tool: "shot", input: { operation: "render" }, failed: false }, { tool: "production", input: { operation: "status" }, failed: true }],
    denied: ["Bash"], turns: 4, finalText: "done",
  });
});
