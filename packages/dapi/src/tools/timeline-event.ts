/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { z } from "zod";
import { defineTool } from "../tool";

const eventId = z.string().trim().min(1).describe("stable event id");
const frame = z.number().int().min(0).describe("timeline frame");
const durationInFrames = z.number().int().min(1).optional().describe("optional event duration in frames");
const anchor = z.object({
  cueId: z.string().trim().min(1).optional(),
  sceneId: z.string().trim().min(1).optional(),
  wordIndex: z.number().int().min(0).optional(),
}).optional();

const common = {
  id: eventId,
  label: z.string().trim().min(1).optional(),
  color: z.string().trim().min(1).optional(),
  durationInFrames: durationInFrames.optional(),
  source: z.enum(["manual", "agent", "transcript", "screenplay"]).optional(),
  anchor,
};

// `defineTool` requires an object schema so the tool can be exposed through
// the catalog JSON schema. Operation-specific requirements are enforced here
// instead of with a discriminated union, which keeps the public tool contract
// compatible with that catalog type.
export const TimelineEventInput = z.object({
  operation: z.enum(["add", "update", "move", "remove"]),
  id: eventId,
  frame: frame.optional(),
  label: z.string().trim().min(1).optional(),
  color: common.color,
  durationInFrames: durationInFrames.optional(),
  source: common.source,
  anchor,
}).superRefine((value, ctx) => {
  if ((value.operation === "add" || value.operation === "move") && value.frame === undefined) {
    ctx.addIssue({ code: "custom", path: ["frame"], message: `${value.operation} requires frame` });
  }
  if (value.operation === "add" && value.label === undefined) {
    ctx.addIssue({ code: "custom", path: ["label"], message: "add requires label" });
  }
  if (value.operation === "update"
    && value.label === undefined
    && value.color === undefined
    && value.durationInFrames === undefined
    && value.source === undefined
    && value.anchor === undefined
    && value.frame === undefined) {
    ctx.addIssue({ code: "custom", message: "update requires at least one event field" });
  }
});

export const TimelineEventRecord = z.object({
  id: eventId,
  frame,
  label: z.string(),
  color: z.string().optional(),
  durationInFrames: z.number().int().min(1).optional(),
  kind: z.literal("event"),
  source: z.enum(["manual", "agent", "transcript", "screenplay"]).optional(),
  anchor: anchor,
});

export const timelineEvent = defineTool({
  name: "timeline_event",
  title: "Edit timeline event",
  description:
    "Add, update, move, or remove a named timeline event. Events are timing anchors for transcript, screenplay, and animation workflows. Frames are integer timeline frames and updates are undoable through the shared timeline command manager.",
  input: TimelineEventInput,
  output: z.object({
    revision: z.number().int().nonnegative(),
    event: TimelineEventRecord.nullable(),
    events: z.array(TimelineEventRecord),
  }),
  environment: "renderer",
});

export type TimelineEventArgs = z.output<typeof timelineEvent.input>;
export type TimelineEventOutput = z.output<typeof timelineEvent.output>;
