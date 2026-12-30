/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { toolJsonSchemas, tools } from "@orbital/dapi";
import type { AiSource } from "../main-channels";
import { present, toCallToolResult, toErrorResult } from "./present";

import type { ShrinkImage } from "./present";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GenericTool, ToolName } from "@orbital/dapi";

/** Cloud-only tools, not offered in a BYOK session. */
const BYOK_HIDDEN: ReadonlySet<string> = new Set(["transcribe", "listen"]);

/** Runs one tool wherever it lives (main or renderer) and returns the handler's raw result. */
export type ToolRunner = (tool: GenericTool, args: unknown, signal: AbortSignal) => Promise<unknown>;

/**
 * Serves the whole catalog on an MCP session: every tool registered with the
 * SDK, which validates arguments against the zod schema and structured
 * content against the output schema, and a `tools/list` of our own.
 *
 * The list is ours because the SDK's converts the zod schemas to JSON Schema
 * draft-07, and the validators clients run reject that dialect — Claude Code
 * fails every call on the `outputSchema` before it reaches the app. What
 * clients get instead is the same schema in 2020-12 (see `toolJsonSchemas`);
 * `tools/call` and the validation behind it stay the SDK's.
 */
export function serveCatalog(
  session: McpServer,
  run: ToolRunner,
  source: () => AiSource = () => "cloud",
  transcribeOk: () => Promise<boolean> = () => Promise.resolve(false),
  shrink?: ShrinkImage,
  localSpeech: () => boolean = () => false,
  toolEnabled: (name: string) => boolean = () => true,
): void {
  for (const tool of tools) {
    session.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.input, outputSchema: tool.output },
      async (args, extra) => {
        try {
          const result = await run(tool, args, extra.signal);
          return toCallToolResult(await present(tool.name as ToolName, args, result), shrink);
        } catch (error) {
          return toErrorResult(error);
        }
      },
    );
  }
  session.server.setRequestHandler(ListToolsRequestSchema, async () => {
    const currentSource = source();
    const local = localSpeech();
    const onDevice = local || (currentSource === "byok" && await transcribeOk());
    return {
      // Read per request: a switch shows in the next list. Calls are checked separately.
      tools: tools.filter((tool) => {
        if (!toolEnabled(tool.name)) return false;
        if (currentSource !== "byok" || !BYOK_HIDDEN.has(tool.name)) return true;
        return tool.name === "transcribe" && onDevice;
      }).map((tool) => {
        const schemas = toolJsonSchemas(tool);
        if (currentSource === "cloud" && tool.name === "generate") {
          const { provider: _, ...properties } = (schemas.inputSchema as { properties: Record<string, unknown> }).properties;
          return { name: tool.name, title: tool.title, description: tool.description, ...schemas, inputSchema: { ...schemas.inputSchema, properties } };
        }
        return { name: tool.name, title: tool.title, description: tool.description, ...schemas };
      }),
    };
  });
}
