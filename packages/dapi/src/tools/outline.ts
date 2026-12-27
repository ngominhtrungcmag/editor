/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { z } from "zod";
import { defineTool } from "../tool";
import { NodeId } from "../schemas";
import { NonNegativeTime } from "../time";

export const outline = defineTool({
  name: "outline",
  title: "Timeline outline",
  description:
    "What plays when, as a short indented text: each node's kind, name, seconds, text or caption lines, and the source file and id it comes from. Read this instead of the project's source to find your way around a video, then open only the file a line names. Without id it lists the project's scenes; pass a scene's id for what is inside, and a start and end with a larger depth for one stretch of it in detail. A node without a source shares the one of the line above it. Times are seconds on the scene's own clock, the one capture uses.",
  input: z.object({
    id: NodeId.optional(),
    depth: z.int().min(1).max(12).optional().describe("levels to show below the id (default: 3)"),
    start: NonNegativeTime.optional().describe("leave out what ends before this time (default: the beginning)"),
    end: NonNegativeTime.optional().describe("leave out what starts after this time (default: the end)"),
  }),
  output: z.object({
    outline: z.string(),
    truncated: z.boolean().describe("whether lines were left out: ask for a smaller depth or an inner id"),
  }),
  environment: "renderer",
});
