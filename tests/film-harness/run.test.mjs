import { describe, expect, it } from "vitest";
import { runBenchmark } from "./run.mjs";

function fakeClient(verdict) {
  const calls = [];
  const response = (method, params) => { calls.push({ method, params }); return verdict(method, params); };
  return {
    calls,
    production: async (method, params) => response(method, params),
    shot: async (method, params) => response(`shot:${method}`, params),
    approvePlan: async (params) => response("approve-plan", params),
  };
}

describe("measured benchmark client", () => {
  it("records false approvals when a reviewer approves every wrong variant", async () => {
    const client = fakeClient(() => ({ approved: true }));
    const result = await runBenchmark({ client, root: new URL("./fixtures/", import.meta.url).pathname });
    expect(result.metrics.falseApprovals).toBe(15);
    expect(result.metrics.falseRejections).toBe(0);
    expect(result.rows).toHaveLength(30);
    expect(client.calls.some((call) => call.method === "create")).toBe(true);
    expect(client.calls.some((call) => call.method === "swap")).toBe(true);
  });

  it("records false rejections when the final reviewer rejects every variant", async () => {
    const client = fakeClient(() => ({ approved: false }));
    const result = await runBenchmark({ client, root: new URL("./fixtures/", import.meta.url).pathname });
    expect(result.metrics.falseRejections).toBe(15);
    expect(result.metrics.falseApprovals).toBe(0);
    expect(client.calls.filter((call) => call.method === "approve-plan")).toHaveLength(15);
  });
});
