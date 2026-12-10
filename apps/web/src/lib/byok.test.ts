/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";

vi.mock("./ipc", () => ({ mainBridge: { call: vi.fn() } }));

import { MAIN_CHANNELS } from "@desktop/main-channels";
import { byokErrorCode, describeByokError, recoverByokJobs } from "./byok";

import type { ByokJobView } from "@diffusionstudio/dapi";

const REASONS = [
  "no-credential",
  "agent-access-off",
  "invalid-credential",
  "rate-limited",
  "provider-failed",
  "submit-unknown",
  "not-found",
  "unsupported",
  "invalid-input",
];

describe("describeByokError", () => {
  it("has copy for every reason", () => {
    for (const reason of REASONS) expect(describeByokError(reason, "m", "fal").text.length).toBeGreaterThan(10);
  });

  it("maps actions", () => {
    expect(describeByokError("no-credential", "", "fal").action).toBe("open-settings");
    expect(describeByokError("invalid-credential", "", "fal").action).toBe("open-settings");
    expect(describeByokError("rate-limited", "", "fal").action).toBe("retry-later");
    expect(describeByokError("agent-access-off", "", "fal").action).toBeUndefined();
  });

  it("warns that a lost submit may be billed and was not retried", () => {
    const { text, action } = describeByokError("submit-unknown", "", "fal");
    expect(text).toMatch(/billed/);
    expect(text).toMatch(/not retried/);
    expect(text).toMatch(/dashboard/);
    expect(action).toBe("check-provider-dashboard");
  });

  it("falls back to the message for unknown codes", () => {
    expect(describeByokError("weird", "boom").text).toBe("boom");
    expect(byokErrorCode(Object.assign(new Error("x"), { code: "rate-limited" }))).toBe("rate-limited");
    expect(byokErrorCode(new Error("x"))).toBeUndefined();
  });
});

const A = "/p/a";
const view = (id: string, over: Partial<ByokJobView>): ByokJobView =>
  ({ id, provider: "fal", model: "m", status: "succeeded", createdAt: 1, cost: "unavailable", assets: [{ filename: "f.png" }], projectDir: A, ...over }) as ByokJobView;

describe("recoverByokJobs", () => {
  it("imports this project's pending jobs, resumes running ones, ignores other projects", async () => {
    let polls = 0;
    const jobs = [
      view("byok:pending", { pendingProject: A }),
      view("byok:running", { status: "running" }),
      view("byok:other", { status: "running", projectDir: "/p/b" }),
      view("byok:other-pending", { pendingProject: "/p/b", projectDir: "/p/b" }),
      view("byok:done", {}),
    ];
    const call = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === MAIN_CHANNELS.BYOK_JOBS) return jobs;
      const id = (payload as { id: string }).id;
      if (id === "byok:running") return view(id, { status: ++polls < 3 ? "running" : "succeeded" });
      return view(id, {});
    });
    const result = await recoverByokJobs(A, { call, sleep: async () => {}, alive: () => true });
    const polled = call.mock.calls.filter(([c]) => c === MAIN_CHANNELS.BYOK_JOB).map(([, p]) => (p as { id: string }).id);
    expect(polled.filter((id) => id === "byok:pending")).toHaveLength(1);
    expect(polled).not.toContain("byok:other");
    expect(polled).not.toContain("byok:other-pending");
    expect(polled).not.toContain("byok:done");
    expect(polls).toBe(3);
    expect(result.imported.map((j) => j.id)).toEqual(["byok:pending"]);
    expect(result.resumed.map((j) => j.status)).toEqual(["succeeded"]);
  });

  it("tolerates a failing poll", async () => {
    const jobs = [view("byok:bad", { status: "running" }), view("byok:ok", { status: "running" })];
    const call = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === MAIN_CHANNELS.BYOK_JOBS) return jobs;
      if ((payload as { id: string }).id === "byok:bad") throw new Error("gone");
      return view("byok:ok", {});
    });
    const result = await recoverByokJobs(A, { call, sleep: async () => {}, alive: () => true });
    expect(result.resumed.map((j) => j.id)).toEqual(["byok:ok"]);
  });
});
