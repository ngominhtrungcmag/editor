#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
import { randomUUID } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspectProject, planProject } from "./client.mjs";
import { matchesDefect, report } from "./score.mjs";

const defaultRoot = fileURLToPath(new URL("./fixtures/", import.meta.url));
const json = async path => JSON.parse(await readFile(path, "utf8"));
export const install = (source, variant, dir) => copyFile(join(source, "variants", variant, "index.tsx"), join(dir, "index.tsx"));

export async function prepare(source, dir) {
  const pkg = await json(join(source, "package.json"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ ...pkg, projectId: randomUUID() }));
  for (const file of await readdir(source)) {
    if (["assets.yml", "assets", "references"].includes(file)) await cp(join(source, file), join(dir, file), { recursive: true });
  }
  await install(source, "wrong", dir);
  if ((await readFile(join(dir, "index.tsx"), "utf8")).includes('from "three"')) {
    const three = fileURLToPath(new URL("../../node_modules/three/", import.meta.url));
    await mkdir(join(dir, "node_modules/three"), { recursive: true });
    for (const file of ["package.json", "build"]) {
      await cp(join(three, file), join(dir, "node_modules/three", file), { recursive: true });
    }
  }
}

async function measureFixture({ client, source, fixture, temporaryRoot, author }) {
  const [truth, plan] = await Promise.all([json(join(source, "truth.json")), json(join(source, "plan.json"))]);
  const variants = truth.repaired ? ["wrong", "repaired", "correct"] : ["wrong", "correct"];
  const rows = [];
  const dir = await realpath(await mkdtemp(join(temporaryRoot, "film-")));
  let start = performance.now();
  try {
    await prepare(source, dir);
    const humanInterventions = await planProject(client, dir, plan);
    let previous;
    for (const variant of variants) {
      const target = truth[variant];
      let authorUsage;
      if (previous) {
        if (author) authorUsage = await author({ dir, plan, briefs: previous.briefs });
        else await install(source, variant, dir);
      }
      const result = await inspectProject(client, dir, plan.shots);
      const { observed, error, gates, reviews, renderTimeMs } = result;
      const matched = observed === null ? null : target.approved ? observed : !observed && matchesDefect(target, gates);
      const detected = !target.approved && observed !== null && gates.some(g => g.gate === target.gate) ? Number(matched) : null;
      const repaired = variant === "correct" && rows[0]?.observed === false && observed !== null ? Number(observed) : null;
      const regression = variant === "repaired" && previous?.reviews.some(r => r.shotId === target.shot && r.approved);
      const tokens = authorUsage ? (Number.isFinite(authorUsage.tokens) && result.tokens !== null
        ? result.tokens + authorUsage.tokens : null) : result.tokens;
      rows.push({
        fixture, variant, expected: target.approved, observed, error, matched, reviews, gates,
        criticalDefectsDetected: target.status ? null : detected,
        repairSuccess: repaired, iterations: 1, tokens, renderTimeMs, totalTimeMs: performance.now() - start,
        humanInterventions: previous ? null : humanInterventions,
        continuityDefects: target.continuity ? detected : null,
        regressions: regression ? detected : null,
      });
      start = performance.now();
      previous = result;
    }
  } catch (error) {
    for (const variant of variants.slice(rows.length)) {
      rows.push({ fixture, variant, expected: truth[variant].approved, observed: null, error: error.message });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return rows;
}

export async function runBenchmark({ client, root = defaultRoot, arm = "measured", author, temporaryRoot = tmpdir(), labels = [] } = {}) {
  if (!client?.production || !client.shot || !client.approvePlan) throw new Error("A connected client and plan approval driver are required");
  if (arm !== "measured" && !author) throw new Error("Agent mode requires a provider command");
  const names = (await readdir(root, { withFileTypes: true })).filter(item => item.isDirectory()).map(item => item.name).sort();
  const rows = [];
  for (const fixture of names) {
    rows.push(...await measureFixture({ client, source: join(root, fixture), fixture, temporaryRoot, author }));
  }
  return report(rows, arm, labels);
}

async function main() {
  const mode = process.argv[2] ?? "measured";
  if (!["measured", "agent"].includes(mode)) throw new Error("mode must be measured or agent");
  if (!process.env.FILM_BENCH_CLIENT) throw new Error("No client connected: set FILM_BENCH_CLIENT to an isolated app adapter");
  const adapter = await import(pathToFileURL(resolve(process.env.FILM_BENCH_CLIENT)).href);
  const client = adapter.default ?? (adapter.createAppClient ? await adapter.createAppClient() : adapter);
  try {
    const labels = process.env.FILM_BENCH_LABELS ? await json(process.env.FILM_BENCH_LABELS) : [];
    const arms = mode === "agent" ? ["no-harness", "skill-only", "visual-feedback", "complete"] : ["measured"];
    const results = [];
    for (const arm of arms) {
      const author = mode === "agent" ? (await import("./author.mjs")).provider(arm, client) : undefined;
      const result = await runBenchmark({ client, arm, author, labels });
      if (!result.metrics.measuredRows) throw new Error(result.rows[0]?.error ?? "No measured variants");
      results.push(result);
    }
    console.log(JSON.stringify(mode === "agent" ? { mode, results } : { mode, ...results[0] }, null, 2));
    process.exitCode = Math.max(...results.map(result => result.exitCode));
  } finally {
    await client.close?.();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
