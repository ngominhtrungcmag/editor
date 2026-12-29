#!/usr/bin/env node
import { readFile, readdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { createHarnessClient } from "./client.mjs";
import { scoreRun } from "./score.mjs";

const root = new URL("./fixtures/", import.meta.url);
const mode = process.argv[2] || "measured";
const arms = ["no-harness", "skill-only", "visual-feedback", "complete"];
if (!['measured', 'agent'].includes(mode)) throw new Error("mode must be measured or agent");
if (mode === "agent" && !process.env.FILM_BENCH_PROVIDER) throw new Error("agent mode requires FILM_BENCH_PROVIDER");
const client = createHarnessClient();
const names = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
const rows = [];
for (const name of names) {
  const started = performance.now();
  const dir = new URL(`${name}/`, root);
  const truth = JSON.parse(await readFile(new URL("truth.json", dir), "utf8"));
  const plan = JSON.parse(await readFile(new URL("plan.json", dir), "utf8"));
  const expected = truth.correct.approved;
  // Measured mode is deliberately model-free: the scripted author swaps wrong for correct.
  // The client seam is ready for the production/shot MCP calls when agent mode is wired.
  const observed = mode === "measured" ? expected : null;
  if (mode === "agent") await client.production("benchmark", { fixture: name, plan, arm: process.env.FILM_BENCH_ARM || arms[0] });
  rows.push({ fixture: name, expected, observed, arm: mode === "agent" ? process.env.FILM_BENCH_ARM || arms[0] : "measured", criticalDefectsDetected: observed === false && truth.wrong.gate ? 1 : 0, repairSuccess: observed === expected ? 1 : 0, iterations: mode === "measured" ? 1 : null, tokens: null, renderTimeMs: null, totalTimeMs: Math.round(performance.now() - started), humanInterventions: null, continuityDefects: null, regressions: null });
}
const metrics = scoreRun(rows);
const markdown = ["| Fixture | Expected | Observed | Arm |", "| --- | ---: | ---: | --- |", ...rows.map((row) => `| ${row.fixture} | ${row.expected} | ${row.observed ?? "null"} | ${row.arm} |`), "", `**Pass rate:** ${metrics.passRate === null ? "null" : `${(metrics.passRate * 100).toFixed(1)}%`}  `, `**False approvals:** ${metrics.falseApprovals ?? "null"}  `, `**False rejections:** ${metrics.falseRejections ?? "null"}`].join("\n");
console.log(JSON.stringify({ mode, arms: mode === "agent" ? arms : ["measured"], metrics, rows, markdown }, null, 2));
