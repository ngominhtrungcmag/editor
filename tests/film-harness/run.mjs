#!/usr/bin/env node
import { readFile, readdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { scoreRun } from "./score.mjs";

const defaultRoot = fileURLToPath(new URL("./fixtures/", import.meta.url));
const arms = ["no-harness", "skill-only", "visual-feedback", "complete"];

function stateApproved(value) {
  return value?.approved === true || value?.status === "APPROVED" || value?.status === "PASS";
}

async function fixtureNames(root) {
  return (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export async function runBenchmark({ client, root = defaultRoot, mode = "measured", arm = "measured" } = {}) {
  if (!client) throw new Error("measured mode requires a connected production/shot client");
  if (!client.production || !client.shot || !client.approvePlan) throw new Error("client must provide production, shot, and approvePlan calls");
  const rows = [];
  for (const name of await fixtureNames(root)) {
    const started = performance.now();
    const dir = `${root}/${name}`;
    const [truth, plan] = await Promise.all([
      readFile(`${dir}/truth.json`, "utf8").then(JSON.parse),
      readFile(`${dir}/plan.json`, "utf8").then(JSON.parse),
    ]);
    const project = { fixture: name, directory: dir, plan, variant: "wrong" };
    const wrongExpected = truth.wrong.approved;
    const correctExpected = truth.correct.approved;

    const created = await client.production("create", project);
    await client.shot("plan", { ...project, created });
    const planApproval = await client.approvePlan({ ...project, requiresHuman: true });
    if (!stateApproved(planApproval)) {
      rows.push({ fixture: name, variant: "wrong", expected: wrongExpected, observed: false, arm, criticalDefectsDetected: 0, repairSuccess: 0, iterations: 1, tokens: null, renderTimeMs: null, totalTimeMs: Math.round(performance.now() - started), humanInterventions: 1, continuityDefects: null, regressions: null });
      rows.push({ fixture: name, variant: "correct", expected: correctExpected, observed: false, arm, criticalDefectsDetected: 0, repairSuccess: 0, iterations: 1, tokens: null, renderTimeMs: null, totalTimeMs: Math.round(performance.now() - started), humanInterventions: 1, continuityDefects: null, regressions: null });
      continue;
    }

    const wrongRender = await client.production("render", { ...project, variant: "wrong" });
    const wrongReview = await client.production("review", { ...project, variant: "wrong", render: wrongRender });
    const wrongObserved = stateApproved(wrongReview);
    await client.production("brief", { ...project, review: wrongReview });
    const swapped = await client.production("swap", { ...project, from: "wrong", to: "correct" });
    const correctRender = await client.production("render", { ...project, variant: "correct", swapped });
    const finalState = await client.production("final-state", { ...project, render: correctRender });
    const correctObserved = stateApproved(finalState);
    rows.push({ fixture: name, variant: "wrong", expected: wrongExpected, observed: wrongObserved, arm, criticalDefectsDetected: wrongObserved === false && wrongExpected === false ? 1 : 0, repairSuccess: correctObserved === correctExpected ? 1 : 0, iterations: 2, tokens: null, renderTimeMs: null, totalTimeMs: Math.round(performance.now() - started), humanInterventions: 1, continuityDefects: null, regressions: null });
    rows.push({ fixture: name, variant: "correct", expected: correctExpected, observed: correctObserved, arm, criticalDefectsDetected: null, repairSuccess: correctObserved === correctExpected ? 1 : 0, iterations: 2, tokens: null, renderTimeMs: null, totalTimeMs: Math.round(performance.now() - started), humanInterventions: 1, continuityDefects: name.includes("continuity") && !correctObserved ? 1 : null, regressions: name.includes("regression") && !correctObserved ? 1 : null });
  }
  const metrics = scoreRun(rows);
  return { mode, arms: mode === "agent" ? arms : ["measured"], metrics, rows, markdown: markdownFor(rows, metrics) };
}

function markdownFor(rows, metrics) {
  return ["| Fixture | Variant | Expected | Observed | Arm |", "| --- | --- | ---: | ---: | --- |", ...rows.map((row) => `| ${row.fixture} | ${row.variant} | ${row.expected} | ${row.observed} | ${row.arm} |`), "", `**Pass rate:** ${metrics.passRate === null ? "null" : `${(metrics.passRate * 100).toFixed(1)}%`}  `, `**False approvals:** ${metrics.falseApprovals ?? "null"}  `, `**False rejections:** ${metrics.falseRejections ?? "null"}`].join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mode = process.argv[2] || "measured";
  if (!['measured', 'agent'].includes(mode)) throw new Error("mode must be measured or agent");
  if (!process.env.FILM_BENCH_CLIENT) {
    console.error("No production/shot client connected; set FILM_BENCH_CLIENT to an injectable client module. No metrics were produced.");
    process.exitCode = 2;
  } else {
    const module = await import(process.env.FILM_BENCH_CLIENT);
    console.log(JSON.stringify(await runBenchmark({ client: module.default ?? module, mode, arm: process.env.FILM_BENCH_ARM || "measured" }), null, 2));
  }
}
