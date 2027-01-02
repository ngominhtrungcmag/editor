import { resolve } from "node:path";
import { expect, it } from "vitest";
import { blenderMcpInvocation } from "./blender-mcp";
import { createCliProgram } from "./index";

it("pins a local, read-only session and ignores inherited remote or execution settings", () => {
  expect(blenderMcpInvocation({ pid: "123" }, {
    PATH: "/bin", BMCP_CONNECT: "host:1234", bmcp_token: "example", BMCP_TCP_LISTEN: "localhost:1234",
    BMCP_EXEC: "full", BMCP_READ_ONLY: "false",
  })).toEqual({
    command: "rust-blender-mcp", args: ["--pid", "123", "--exec", "off", "--read-only"], env: { PATH: "/bin" },
  });
});

it("allows typed edits only by explicit opt-in and still disables Python", () => {
  const mcpBin = resolve("MCP binaries", "rust-blender-mcp");
  expect(blenderMcpInvocation({ pid: "123", edit: true, mcpBin }, { ORBITAL_BLENDER_MCP_BIN: "other" }))
    .toMatchObject({ command: mcpBin, args: ["--pid", "123", "--exec", "off"] });
});

it.each(["0", "-1", "123.5", "1e3", "4294967296"])("rejects invalid PID %s", (pid) => {
  expect(() => blenderMcpInvocation({ pid }, {})).toThrow("positive Blender process ID");
});

it("keeps CLI errors off the MCP stdout stream", async () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exitCodes: number[] = [];
  const cli = createCliProgram({
    stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line), setExitCode: (code) => exitCodes.push(code),
  });
  await cli.parseAsync(["blender", "mcp", "--pid", "0"], { from: "user" });
  expect(stdout).toEqual([]);
  expect(stderr).toEqual(["Pass a positive Blender process ID with --pid."]);
  expect(exitCodes).toEqual([2]);
});
