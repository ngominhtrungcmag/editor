// SPDX-License-Identifier: MPL-2.0
import { expect, it } from "vitest";
import { authorTrace, commandLine } from "./author.mjs";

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
