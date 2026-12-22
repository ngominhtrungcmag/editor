/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubGlobal("DOMMatrix", class {});
});

import { createTimelineCommandManager, createTimelineState } from "@orbital/runtime";

import { timelineEvent } from "./timeline-event";

function setup() {
  const manager = createTimelineCommandManager(createTimelineState());
  const ctx = {
    requireSession: () => ({
      engine: { executeTimelineCommand: manager.execute },
    }),
  } as never;
  return { manager, ctx };
}

describe("timeline_event handler", () => {
  it("routes named event edits through the shared timeline command manager", async () => {
    const { manager, ctx } = setup();

    const added = await timelineEvent({
      operation: "add",
      id: "hook",
      frame: 30,
      label: "Hook",
      source: "transcript",
      anchor: { cueId: "cue-1", wordIndex: 2 },
    }, ctx);
    expect(added.revision).toBe(1);
    expect(added.event).toMatchObject({ id: "hook", kind: "event", frame: 30 });

    const moved = await timelineEvent({ operation: "move", id: "hook", frame: 45 }, ctx);
    expect(moved.event).toMatchObject({ id: "hook", frame: 45 });
    expect(manager.getState().markers[0]?.kind).toBe("event");

    const removed = await timelineEvent({ operation: "remove", id: "hook" }, ctx);
    expect(removed.event).toBeNull();
    expect(removed.events).toEqual([]);
  });

  it("returns an actionable error for an event that does not exist", async () => {
    const { ctx } = setup();
    await expect(timelineEvent({ operation: "move", id: "missing", frame: 10 }, ctx))
      .rejects.toThrow(/does not exist/);
  });
});
