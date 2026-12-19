/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("solid-js", () => vi.importActual<typeof import("solid-js")>("solid-js/dist/solid.js"));
vi.mock("./ipc", () => ({ mainBridge: { call: vi.fn(), handle: vi.fn() } }));
vi.mock("./desktop", () => ({ isLegacyDesktop: vi.fn(() => false) }));
vi.mock("somoto", () => ({ toast: { error: vi.fn() } }));

import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { createRoot } from "solid-js";
import { toast } from "somoto";
import { byokErrorCode, describeByokError, recoverByokJobs, recoverySummary, runByok } from "./byok";

import { mainBridge } from "./ipc";
import { isLegacyDesktop } from "./desktop";

import type { ByokJobView } from "@orbital/dapi";

describe("provider status lifecycle", () => {
  const call = vi.mocked(mainBridge.call);
  const statusReads = () => call.mock.calls.filter(([channel]) => channel === MAIN_CHANNELS.CREDENTIALS_STATUS);

  afterEach(() => {
    call.mockReset();
    vi.mocked(isLegacyDesktop).mockReset();
    vi.unstubAllGlobals();
  });

  async function restoreByok(legacy: boolean) {
    vi.resetModules();
    vi.stubGlobal("window", { desktop: {} });
    vi.mocked(isLegacyDesktop).mockReturnValue(legacy);
    let enabled = true;
    call.mockImplementation(async (channel, data) => {
      if (channel === MAIN_CHANNELS.AI_SOURCE_GET) return "byok";
      if (channel === MAIN_CHANNELS.AI_SOURCE_SET) return (data as { source: string }).source;
      if (channel === MAIN_CHANNELS.CREDENTIALS_STATUS) {
        return { storageAvailable: true, providers: [{ provider: "fal", enabled }] };
      }
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const byok = await import("./byok");
    const mode = await import("./byok-mode");
    expect(mode.byokOnly()).toBe(true);
    return { ...byok, ...mode, revoke: () => { enabled = false; } };
  }

  it("defers persisted Legacy status until the editor, follows mode changes, and stops watching on exit", async () => {
    const byok = await restoreByok(true);
    expect(statusReads()).toHaveLength(0);

    const dispose = createRoot((dispose) => {
      byok.watchByokEnabled();
      return dispose;
    });
    try {
      await vi.waitFor(() => expect(byok.byokEnabled()).toEqual(["fal"]));
      expect(statusReads()).toHaveLength(1);
      await byok.setByokOnly(false);
      expect(statusReads()).toHaveLength(1);
      byok.revoke();
      await byok.setByokOnly(true);
      await vi.waitFor(() => expect(byok.byokEnabled()).toEqual([]));
      expect(statusReads()).toHaveLength(2);
    } finally {
      dispose();
    }
    await byok.setByokOnly(false);
    await byok.setByokOnly(true);
    expect(statusReads()).toHaveLength(2);
    await byok.refreshByokEnabled();
    expect(statusReads()).toHaveLength(3);
  });

  it("reads persisted Electron provider status on startup", async () => {
    const byok = await restoreByok(false);
    await vi.waitFor(() => expect(byok.byokEnabled()).toEqual(["fal"]));
    expect(statusReads()).toHaveLength(1);
  });
});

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
const busy = Object.assign(new Error("The BYOK host is unavailable or busy."), { code: "byok-host-busy" });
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

  it("imports every pending result through a host that handles one job at a time", async () => {
    const jobs = ["byok:first", "byok:second"].map((id) => view(id, { pendingProject: A }));
    let inFlight = false;
    const call = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === MAIN_CHANNELS.BYOK_JOBS) return jobs;
      if (inFlight) throw busy;
      inFlight = true;
      await Promise.resolve();
      inFlight = false;
      return view((payload as { id: string }).id, {});
    });
    const result = await recoverByokJobs(A, { call });
    expect(result.imported.map((job) => job.id)).toEqual(jobs.map((job) => job.id));
  });

  it.each([true, false])("surfaces manual recovery once without retrying (pending: %s)", async (pending) => {
    vi.mocked(toast.error).mockClear();
    const legacy = view("byok:legacy", pending ? { pendingProject: A } : { status: "running" });
    const call = vi.fn(async (channel: string, payload?: unknown) => {
      if (channel === MAIN_CHANNELS.BYOK_JOBS) {
        return [legacy, view("byok:other", { pendingProject: "/p/b", projectDir: "/p/b" })];
      }
      expect(channel).toBe(MAIN_CHANNELS.BYOK_JOB);
      expect(payload).toEqual({ id: legacy.id });
      throw Object.assign(new Error("internal /project/path"), { code: "manual-recovery" });
    });
    const result = await recoverByokJobs(A, { call, sleep: async () => {} });
    expect(call).toHaveBeenCalledTimes(2);
    expect(recoverySummary(result)).toBeUndefined();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("Paid result needs manual recovery", {
      description: "Recover the result from the provider dashboard before submitting again.",
    });
  });

  it("does not deliver manual recovery to an editor that has closed during the request", async () => {
    vi.mocked(toast.error).mockClear();
    let alive = true;
    const call = vi.fn(async (channel: string) => {
      if (channel === MAIN_CHANNELS.BYOK_JOBS) return [view("byok:legacy", { pendingProject: A })];
      alive = false;
      throw Object.assign(new Error("manual recovery"), { code: "manual-recovery" });
    });
    const result = await recoverByokJobs(A, { call, alive: () => alive });
    expect(call).toHaveBeenCalledTimes(2);
    expect(toast.error).not.toHaveBeenCalled();
    expect(recoverySummary(result)).toBeUndefined();
  });
});

describe("BYOK recovery contention", () => {
  afterEach(() => {
    vi.mocked(isLegacyDesktop).mockReset();
    vi.mocked(toast.error).mockClear();
  });

  it("imports a pending result after the host becomes free", async () => {
    vi.mocked(isLegacyDesktop).mockReturnValue(true);
    const pending = view("byok:pending", { pendingProject: A });
    const imported = view(pending.id, {});
    const call = vi.fn().mockResolvedValueOnce([pending]).mockRejectedValueOnce(busy).mockResolvedValueOnce(imported);
    const sleep = vi.fn(async () => {});
    expect(await recoverByokJobs(A, { call, sleep })).toEqual({ imported: [imported], resumed: [] });
    expect(call.mock.calls).toEqual([
      [MAIN_CHANNELS.BYOK_JOBS, undefined],
      [MAIN_CHANNELS.BYOK_JOB, { id: pending.id }],
      [MAIN_CHANNELS.BYOK_JOB, { id: pending.id }],
    ]);
    expect(sleep).toHaveBeenCalledExactlyOnceWith(1500);
  });

  it.each([
    { error: busy, close: false, attempts: 5, waits: 4 },
    { error: busy, close: true, attempts: 1, waits: 1 },
    { error: new Error("import failed"), close: false, attempts: 1, waits: 0 },
  ])("limits pending import attempts to $attempts with $waits waits", async ({ error, close, attempts, waits }) => {
    vi.mocked(isLegacyDesktop).mockReturnValue(true);
    const pending = view("byok:pending", { pendingProject: A });
    const call = vi.fn().mockResolvedValueOnce([pending]).mockRejectedValue(error);
    let alive = true;
    const sleep = vi.fn(async () => { if (close) alive = false; });
    expect(await recoverByokJobs(A, { call, sleep, alive: () => alive })).toEqual({ imported: [], resumed: [] });
    expect(call.mock.calls.slice(1)).toEqual(Array.from({ length: attempts }, () => [MAIN_CHANNELS.BYOK_JOB, { id: pending.id }]));
    expect(sleep).toHaveBeenCalledTimes(waits);
  });

  it("warns once when the Legacy list remains busy after bounded retries", async () => {
    vi.mocked(isLegacyDesktop).mockReturnValue(true);
    vi.mocked(toast.error).mockClear();
    const call = vi.fn().mockRejectedValue(busy);
    const sleep = vi.fn(async () => {});
    expect(await recoverByokJobs(A, { call, sleep })).toEqual({ imported: [], resumed: [] });
    expect(call.mock.calls).toEqual(Array.from({ length: 5 }, () => [MAIN_CHANNELS.BYOK_JOBS, undefined]));
    expect(sleep).toHaveBeenCalledTimes(4);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("Could not check for paid results", {
      description: "The BYOK host is busy. Reopen this project to check again or review your jobs in the provider dashboard.",
    });
  });

  it("stops retrying when the original editor closes during the wait", async () => {
    vi.mocked(isLegacyDesktop).mockReturnValue(true);
    let alive = true;
    const call = vi.fn().mockRejectedValue(busy);
    const sleep = async () => { alive = false; };
    expect(await recoverByokJobs(A, { call, sleep, alive: () => alive })).toEqual({ imported: [], resumed: [] });
    expect(call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.BYOK_JOBS, undefined);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    { legacy: true, error: new Error(busy.message) },
    { legacy: true, error: new Error("Select BYOK in the active desktop document.") },
    { legacy: false, error: busy },
  ])("passes through non-retryable errors (Legacy: $legacy, $error.message)", async ({ legacy, error }) => {
    vi.mocked(isLegacyDesktop).mockReturnValue(legacy);
    const call = vi.fn().mockRejectedValue(error);
    const sleep = vi.fn(async () => {});
    await expect(recoverByokJobs(A, { call, sleep })).rejects.toBe(error);
    expect(call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.BYOK_JOBS, undefined);
    expect(sleep).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

it("recovers the busy list after an active poll and still sends and retries same-job cancellation", async () => {
  vi.useFakeTimers();
  vi.mocked(isLegacyDesktop).mockReturnValue(true);
  vi.mocked(toast.error).mockClear();
  const call = vi.mocked(mainBridge.call);
  const running = view("byok:poll", { status: "running" });
  const canceled = view(running.id, { status: "canceled" });
  const pending = view("byok:pending", { pendingProject: A });
  const legacy = view("byok:legacy", {
    pendingProject: A, error: { code: "manual-recovery", message: "internal /project/path" },
  });
  let finishPoll!: (job: ByokJobView) => void;
  call.mockResolvedValueOnce(running);
  call.mockImplementationOnce(() => new Promise<ByokJobView>((resolve) => { finishPoll = resolve; }));
  call.mockRejectedValueOnce(new Error("busy"));
  call.mockResolvedValueOnce(canceled);
  const recoveryCall = vi.fn(async (channel: string, payload?: unknown) => {
    if (channel === MAIN_CHANNELS.BYOK_JOBS) return [
      pending, legacy, view("byok:done", {}), { ...legacy, id: "byok:other", projectDir: "/p/b", pendingProject: "/p/b" },
    ];
    expect(payload).toEqual({ id: pending.id });
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("Paid result needs manual recovery", {
      description: "Recover the result from the provider dashboard before submitting again.",
    });
    throw new Error("busy");
  }).mockRejectedValueOnce(busy);
  const controller = new AbortController();
  try {
    const result = runByok("fal", {}, A, () => {}, controller.signal, () => true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(call).toHaveBeenLastCalledWith(MAIN_CHANNELS.BYOK_JOB, { id: running.id });
    const recovery = recoverByokJobs(A, { call: recoveryCall });
    expect(recoveryCall).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.BYOK_JOBS, undefined);
    controller.abort();
    expect(call).toHaveBeenLastCalledWith(MAIN_CHANNELS.BYOK_JOB, { id: running.id, cancel: true });
    expect(toast.error).not.toHaveBeenCalled();
    finishPoll(running);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await recovery).toEqual({ imported: [], resumed: [] });
    expect(recoveryCall.mock.calls).toEqual([
      [MAIN_CHANNELS.BYOK_JOBS, undefined],
      [MAIN_CHANNELS.BYOK_JOBS, undefined],
      [MAIN_CHANNELS.BYOK_JOB, { id: pending.id }],
    ]);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(await result).toEqual(canceled);
    expect(call.mock.calls.filter(([, payload]) => (payload as { cancel?: boolean })?.cancel)).toHaveLength(2);
  } finally {
    vi.useRealTimers();
    vi.mocked(isLegacyDesktop).mockReset();
    call.mockReset();
  }
});

it("reports a recovered submission intent without polling or resubmitting it", async () => {
  const call = vi.fn(async () => [view("byok:ambiguous", {
    status: "failed", assets: [], error: { code: "submit-unknown", message: "" },
  })]);
  const warnAmbiguous = vi.fn();
  const result = await recoverByokJobs(A, { call, warnAmbiguous });
  expect(call).toHaveBeenCalledTimes(1);
  expect(warnAmbiguous).toHaveBeenCalledExactlyOnceWith(1);
  expect(recoverySummary(result)).toBeUndefined();
});
