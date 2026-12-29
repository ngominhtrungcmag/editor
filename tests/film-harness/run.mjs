#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
import { randomUUID } from "node:crypto";
import { appendFile, copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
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

async function measureFixture({ client, source, fixture, temporaryRoot }) {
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
      if (previous) await install(source, variant, dir);
      const result = await inspectProject(client, dir, plan.shots);
      const { observed, error, gates, reviews, renderTimeMs } = result;
      const matched = observed === null ? null : target.approved ? observed : !observed && matchesDefect(target, gates);
      const detected = !target.approved && observed !== null && gates.some(g => g.gate === target.gate) ? Number(matched) : null;
      const repaired = variant === "correct" && rows[0]?.observed === false && observed !== null ? Number(observed) : null;
      const regression = variant === "repaired" && previous?.reviews.some(r => r.shotId === target.shot && r.approved);
      const tokens = result.tokens;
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

export async function runAgentFixture({ client, source, fixture, arm, temporaryRoot, output, author }) {
  const { intent, shots } = await json(join(source, "plan.json"));
  const expected = (await json(join(source, "truth.json"))).correct.approved;
  const started = performance.now();
  const raw = { fixture, variant: "correct", arm, expected, observed: null, error: null, matched: null, verdict: null,
    status: "failed", author: null, reviews: [], gates: [], tokens: null, outputPictures: [], renderTimeMs: null, humanInterventions: null, iterations: null };
  let dir;
  await mkdir(output, { recursive: true });
  try {
    dir = await realpath(await mkdtemp(join(temporaryRoot, "film-author-")));
    await prepare(source, dir);
    raw.baseline = { structuralCheck: await client.visual("check", { id: shots[0].scene }, dir) };
    raw.humanInterventions = await planProject(client, dir, { intent, shots });
    const plan = { intent, shots };
    raw.author = await author({ dir, plan, output });
    // Read before the harness judges, so its own renders and reviews do not count as the agent's.
    const end = await client.production({ operation: "status", dir });
    raw.agentEnd = { state: end.state, shots: end.shots?.map(({ id, state }) => ({ id, state })), usage: end.usage ?? null };
    raw.iterations = Number.isSafeInteger(end.usage?.renders) ? end.usage.renders : null;
    const { status, error } = raw.author;
    raw.status = status;
    raw.error = error;
    await copyFile(join(dir, "index.tsx"), join(output, "authored.tsx"));
    const result = await inspectProject(client, dir, shots, async (images, shotId) => {
      const folder = join(output, "pictures", shotId);
      await mkdir(folder, { recursive: true });
      const saved = [];
      for (const [index, image] of images.entries()) {
        const file = `pictures/${shotId}/${String(index).padStart(2, "0")}.png`;
        await copyFile(image.path, join(output, file));
        saved.push({ timecode: image.timecode, file });
      }
      raw.outputPictures.push(...saved.map(item => ({ shotId, ...item })));
      return saved;
    });
    const current = await client.production({ operation: "status", dir });
    raw.appUsage = current.usage ?? null;
    raw.reviews = result.reviews;
    raw.gates = result.gates;
    raw.renderTimeMs = result.renderTimeMs;
    raw.verdict = result.observed;
    if (status === "completed") {
      raw.observed = result.observed;
      raw.matched = result.observed === null ? null : expected === result.observed;
      raw.repairSuccess = result.observed === null ? null : Number(result.observed);
      raw.error = result.error;
      if (result.observed === null) raw.status = "inconclusive";
    }
    const usage = current.usage;
    const reviewTokens = Number.isFinite(usage?.inputTokens) && Number.isFinite(usage?.outputTokens) ? usage.inputTokens + usage.outputTokens : result.tokens;
    raw.tokens = Number.isFinite(raw.author.tokens) && Number.isFinite(reviewTokens) ? raw.author.tokens + reviewTokens : null;
  } catch (error) {
    raw.status = raw.author?.status === "timeout" ? "timeout" : "failed";
    raw.error = [raw.error, error.message].filter(Boolean).join("; ");
  } finally {
    raw.totalTimeMs = performance.now() - started;
    raw.seconds = raw.totalTimeMs / 1000;
    await writeFile(join(output, "run.json"), `${JSON.stringify(raw, null, 2)}\n`);
    if (dir) await rm(dir, { recursive: true, force: true });
  }
  return raw;
}

export async function runBenchmark({ client, root = defaultRoot, arm = "measured", author, temporaryRoot = tmpdir(), output, selected, labels = [] } = {}) {
  if (!client?.production || !client.shot || !client.approvePlan) throw new Error("A connected client and plan approval driver are required");
  if (arm !== "measured" && !author) throw new Error("Agent mode requires a provider command");
  const names = (await readdir(root, { withFileTypes: true })).filter(item => item.isDirectory()).map(item => item.name).sort();
  const rows = [];
  if (selected && !names.includes(selected)) throw new Error(`Unknown fixture: ${selected}`);
  for (const fixture of selected ? [selected] : names) {
    const source = join(root, fixture);
    if (arm === "measured") rows.push(...await measureFixture({ client, source, fixture, temporaryRoot }));
    else {
      if (!output) throw new Error("Agent mode requires an output directory for raw results");
      rows.push(await runAgentFixture({ client, source, fixture, arm, temporaryRoot, output: join(output, arm, fixture), author }));
    }
  }
  return report(rows, arm, labels);
}

async function main() {
  const mode = process.argv[2] ?? "measured";
  if (!["measured", "agent"].includes(mode)) throw new Error("mode must be measured or agent");
  if (!process.env.FILM_BENCH_CLIENT) throw new Error("No client connected: set FILM_BENCH_CLIENT to an isolated app adapter");
  const adapter = await import(pathToFileURL(resolve(process.env.FILM_BENCH_CLIENT)).href);
  const output = process.env.FILM_BENCH_OUTPUT ? resolve(process.env.FILM_BENCH_OUTPUT) : null;
  if (mode === "agent" && !output) throw new Error("Agent mode requires FILM_BENCH_OUTPUT for raw results");
  if (output) await mkdir(output, { recursive: true });
  const onCall = output ? entry => appendFile(join(output, "app.jsonl"), `${JSON.stringify(entry)}\n`) : undefined;
  let client;
  try {
    client = adapter.default ?? (adapter.createAppClient ? await adapter.createAppClient({
      onCall, mcpPort: Number(process.env.FILM_BENCH_MCP_PORT ?? 3421), debugPort: Number(process.env.FILM_BENCH_DEBUG_PORT ?? 9501),
    }) : adapter);
    const labels = process.env.FILM_BENCH_LABELS ? await json(process.env.FILM_BENCH_LABELS) : [];
    const agent = mode === "agent" ? await import("./author.mjs") : null;
    const selectedArm = process.env.FILM_BENCH_ARM;
    if (selectedArm && !agent?.ARMS.includes(selectedArm)) throw new Error(`Unknown agent arm: ${selectedArm}`);
    const arms = agent ? (selectedArm ? [selectedArm] : agent.ARMS) : ["measured"];
    const results = [];
    for (const arm of arms) {
      const author = agent?.provider(arm, client);
      const result = await runBenchmark({ client, arm, author, labels, output, temporaryRoot: client.dir ?? tmpdir(), selected: process.env.FILM_BENCH_FIXTURE });
      if (!agent && !result.metrics.measuredRows) throw new Error(result.rows[0]?.error ?? "No measured variants");
      results.push(result);
    }
    console.log(JSON.stringify(mode === "agent" ? { mode, results } : { mode, ...results[0] }, null, 2));
    process.exitCode = Math.max(...results.map(result => result.exitCode));
  } finally {
    await client?.close?.();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
