// SPDX-License-Identifier: MPL-2.0
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { runBenchmark } from "./run.mjs";

function clientFor(decide, approve = true) {
  const calls = [];
  const dirs = new Set();
  return {
    calls,
    dirs,
    async approvePlan({ dir }) {
      expect(dirs.has(dir)).toBe(true);
      return { approved: approve };
    },
    async production({ operation, dir, intent, shots }) {
      calls.push(operation);
      if (operation === "create") {
        expect(intent.objective).toBeTruthy();
        expect(dirs.has(dir)).toBe(false);
        dirs.add(dir);
        expect(readdirSync(dir)).not.toContain("truth.json");
        expect(readdirSync(dir)).not.toContain("variants");
      } else {
        expect(dirs.has(dir)).toBe(true);
        if (operation === "plan") expect(shots.length).toBeGreaterThan(0);
        else expect(operation).toBe("status");
      }
      return { state: "SHOTS", gates: operation === "status" ? [{ gate: "G6", status: "PASS" }] : [] };
    },
    async shot(args) {
      const { operation, dir, shotId } = args;
      expect(Object.keys(args).sort()).toEqual(["dir", "operation", "shotId"]);
      expect(dirs.has(dir)).toBe(true);
      expect(["render", "review", "brief"]).toContain(operation);
      calls.push(`${operation}:${shotId}`);
      if (operation === "review") {
        expect(calls.at(-2)).toBe(`render:${shotId}`);
        return decide(readFileSync(join(dir, "index.tsx"), "utf8"), shotId);
      }
      return {};
    },
  };
}

it("scores both negative stages, renders each shot on the same production and cleans up", async () => {
  const client = clientFor(() => ({ state: "APPROVED" }));
  const result = await runBenchmark({ client });
  expect(result.metrics).toMatchObject({ rows: 31, falseApprovals: 16, falseRejections: 0, errors: 0 });
  expect(result.rows.filter(row => row.variant === "wrong" && row.observed)).toHaveLength(15);
  expect(result.exitCode).toBe(1);
  expect(client.calls.filter(call => call.startsWith("review:"))).toHaveLength(36);
  expect(client.calls.filter(call => call === "review:ticket")).toHaveLength(3);
  expect(client.dirs.size).toBe(15);
  for (const dir of client.dirs) expect(existsSync(dir)).toBe(false);
});

it("counts rejected correct variants without crediting arbitrary rejections as detections", async () => {
  const result = await runBenchmark({ client: clientFor(() => ({ state: "REVISION" })) });
  expect(result.metrics).toMatchObject({ falseApprovals: 0, falseRejections: 15, repairSuccess: 0 });
  expect(result.metrics.criticalDefectsDetected).toBe(0);
  expect(result.byFixture["camera-framing"].criticalDefectsDetected).toBeNull();
  expect(result.exitCode).toBe(1);
});

it("observes the shared component before, during and after repair from actual files", async () => {
  const seen = [];
  const client = clientFor((source, shot) => {
    if (shot === "ticket" || shot === "emblem") {
      const size = source.match(/const diameter = (.+);/)[1];
      seen.push([shot, size]);
      if ((shot === "ticket" && size === "320") || (shot === "emblem" && size === "160")) {
        const requirementId = shot === "ticket" ? "badge-size" : "hero-size";
        return { state: "REVISION", gates: [{ gate: "G3", status: "FAIL", defects: [{ requirementId, severity: "critical" }] }] };
      }
    }
    return { state: "APPROVED" };
  });
  const result = await runBenchmark({ client });
  expect(seen).toEqual(["160", "320", "props.large ? 320 : 160"].flatMap(size => [["emblem", size], ["ticket", size]]));
  expect(result.byFixture["shot-2-regression"]).toMatchObject({ passRate: 1, criticalDefectsDetected: 2, regressions: 1, repairSuccess: 1 });
  expect(client.calls).toContain("brief:ticket");
});

it("treats a denied plan as missing observations and fails the run", async () => {
  const client = clientFor(() => { throw new Error("unexpected review"); }, false);
  const result = await runBenchmark({ client });
  expect(result.metrics).toMatchObject({ rows: 31, measuredRows: 0, errors: 31, falseRejections: null, passRate: null });
  expect(result.rows.every(row => row.observed === null && row.error)).toBe(true);
  expect(client.calls.some(call => call.startsWith("render:"))).toBe(false);
  expect(result.exitCode).toBe(2);
});

it("scores the live MCP review shape with a shot array and nested reviewer usage", async () => {
  const client = clientFor((_source, id) => ({
    shots: [{ id, state: "APPROVED" }], gates: [],
    review: { status: "reviewed", usage: { inputTokens: 30, outputTokens: 7 } },
  }));
  const result = await runBenchmark({ client });
  expect(result.metrics.measuredRows).toBe(31);
  expect(result.rows.find(row => row.fixture === "composition-2d")).toMatchObject({ observed: true, tokens: 37 });
});

it("rejects missing client configuration before printing any metrics", () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./run.mjs", import.meta.url)), "measured"], {
    env: { ...process.env, FILM_BENCH_CLIENT: "" }, encoding: "utf8",
  });
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("FILM_BENCH_CLIENT");
  expect(result.stdout).toBe("");
});
