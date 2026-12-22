/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { DapiError, type TimelineEventArgs, type TimelineEventOutput } from "@orbital/dapi";
import type { TimelineCommandInput, TimelineMarker } from "@orbital/runtime";

import type { ToolHandler } from "../handler";

function commandFor(args: TimelineEventArgs): TimelineCommandInput {
  switch (args.operation) {
    case "add":
      return {
        type: "add-event",
        event: {
          id: args.id,
          frame: args.frame!,
          label: args.label!,
          kind: "event",
          ...(args.color !== undefined ? { color: args.color } : {}),
          ...(args.durationInFrames !== undefined ? { durationInFrames: args.durationInFrames } : {}),
          source: args.source ?? "agent",
          ...(args.anchor !== undefined ? { anchor: args.anchor } : {}),
        },
      };
    case "update": {
      const patch: Partial<Omit<TimelineMarker, "id">> = {};
      if (args.frame !== undefined) patch.frame = args.frame;
      if (args.label !== undefined) patch.label = args.label;
      if (args.color !== undefined) patch.color = args.color;
      if (args.durationInFrames !== undefined) patch.durationInFrames = args.durationInFrames;
      if (args.source !== undefined) patch.source = args.source;
      if (args.anchor !== undefined) patch.anchor = args.anchor;
      return { type: "update-marker", markerId: args.id, patch };
    }
    case "move":
      return { type: "move-marker", markerId: args.id, frame: args.frame! };
    case "remove":
      return { type: "remove-marker", markerId: args.id };
  }
}

function findEvent(markers: readonly TimelineMarker[], id: string): TimelineEventOutput["event"] {
  const marker = markers.find((candidate) => candidate.id === id && candidate.kind === "event");
  return marker ? (marker as TimelineEventOutput["event"]) : null;
}

export const timelineEvent: ToolHandler<"timeline_event"> = async (args, ctx) => {
  const session = ctx.requireSession();
  const result = session.engine.executeTimelineCommand(commandFor(args), "agent");
  if (!result.ok) throw new DapiError("invalid-input", result.error.message);

  return {
    revision: result.revision,
    event: args.operation === "remove" ? null : findEvent(result.state.markers, args.id),
    events: result.state.markers.filter((marker) => marker.kind === "event") as TimelineEventOutput["events"],
  };
};
