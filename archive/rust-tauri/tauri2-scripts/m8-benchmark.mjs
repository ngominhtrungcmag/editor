/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFile, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 30_000;

export function uniqueBundleBytes(bundle) {
  const seen = new Set();
  let total = 0;
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        visit(path);
        continue;
      }
      const stat = lstatSync(path);
      const key = `${stat.dev}:${stat.ino}`;
      if (!seen.has(key)) {
        seen.add(key);
        total += stat.size;
      }
    }
  };
  visit(resolve(bundle));
  return total;
}

export function treePids(rows, rootPid) {
  const pids = new Set([Number(rootPid)]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (pids.has(row.ppid) && !pids.has(row.pid)) {
        pids.add(row.pid);
        changed = true;
      }
    }
  }
  return pids;
}

export function treeRss(rows, rootPid) {
  const pids = treePids(rows, rootPid);
  return rows.filter((row) => pids.has(row.pid)).reduce((sum, row) => sum + row.rssKiB, 0);
}

function parsePs(output) {
  return output.trim().split("\n").filter(Boolean).map((line) => {
    const [pid, ppid, rssKiB] = line.trim().split(/\s+/).map(Number);
    return { pid, ppid, rssKiB };
  }).filter((row) => Number.isFinite(row.pid) && Number.isFinite(row.ppid) && Number.isFinite(row.rssKiB));
}

async function processTreeRss(pid) {
  const { stdout } = await execFileAsync("ps", ["-axo", "pid=,ppid=,rss="]);
  return treeRss(parsePs(stdout), pid);
}

function appExecutable(bundle) {
  const app = resolve(bundle);
  if (!app.endsWith(".app")) return app;
  const plist = join(app, "Contents", "Info.plist");
  const executable = readFileSync(plist, "utf8").match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
  if (!executable) throw new Error(`CFBundleExecutable is missing from ${plist}`);
  return join(app, "Contents", "MacOS", executable);
}

async function visibleWindow(pid) {
  const script = `tell application "System Events"\nset matches to every application process whose unix id is ${pid}\nif (count of matches) is 0 then return false\nrepeat with processItem in matches\nif visible of processItem is true then\nrepeat with candidate in windows of processItem\nif value of attribute "AXSubrole" of candidate is "AXStandardWindow" and value of attribute "AXMinimized" of candidate is false then return true\nend repeat\nend if\nend repeat\nreturn false\nend tell`;
  try {
    const { stdout } = await execFileAsync("osascript", ["-e", script], { timeout: 2_000 });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

async function waitForWindow(pid, timeoutMs) {
  const started = performance.now();
  while (performance.now() - started < timeoutMs) {
    if (await visibleWindow(pid)) return Math.round(performance.now() - started);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  throw new Error(`no visible standard window within ${timeoutMs} ms`);
}

async function sampleInteraction(script, env, pid, samples, timeoutMs) {
  const child = spawn(script, { shell: true, env: { ...process.env, ...env }, stdio: "ignore" });
  const started = performance.now();
  while (child.exitCode === null && child.signalCode === null) {
    if (performance.now() - started > timeoutMs) {
      child.kill("SIGTERM");
      throw new Error(`interaction script exceeded ${timeoutMs} ms`);
    }
    samples.push({ atMs: Math.round(performance.now()), rssKiB: await processTreeRss(pid) });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  if (child.exitCode !== 0 || child.signalCode !== null) throw new Error(`interaction script exited with ${child.exitCode ?? child.signalCode}`);
}

async function runTrial(shell, bundle, interactionScript, trial, options) {
  const profile = join(options.output, `${shell}-${trial}`);
  mkdirSync(join(profile, "tmp"), { recursive: true, mode: 0o700 });
  const executable = appExecutable(bundle);
  const args = shell === "electron" ? [`--user-data-dir=${profile}`, "--use-mock-keychain"] : [];
  const env = { HOME: profile, CFFIXED_USER_HOME: profile, TMPDIR: join(profile, "tmp"), ORBITAL_BENCHMARK_SHELL: shell, ORBITAL_BENCHMARK_PROFILE: profile };
  const logPath = join(profile, "app.log");
  const app = spawn(executable, args, { cwd: profile, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "ignore", "ignore"] });
  const samples = [];
  try {
    const coldStartMs = await waitForWindow(app.pid, options.timeoutMs);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, options.idleMs));
    const idleRssKiB = await processTreeRss(app.pid);
    let editReload = { status: "NOT_RUN", reason: "interaction script not provided" };
    if (interactionScript) {
      const interactionSamples = [];
      await sampleInteraction(interactionScript, { ...env, ORBITAL_BENCHMARK_PID: String(app.pid) }, app.pid, interactionSamples, options.interactionTimeoutMs);
      editReload = {
        status: "PASS",
        peakRssKiB: Math.max(0, ...interactionSamples.map((sample) => sample.rssKiB)),
        samples: interactionSamples,
      };
    }
    return { shell, trial, coldStartMs, idleRssKiB, rssScope: "parent-process-tree-as-reported-by-ps", editReload };
  } finally {
    try {
      process.kill(-app.pid, "SIGTERM");
    } catch {}
    if (app.exitCode === null) await new Promise((resolvePromise) => app.once("exit", resolvePromise));
  }
}

function parseArgs(argv) {
  const options = { trials: 3, idleMs: 30_000, timeoutMs: DEFAULT_TIMEOUT_MS, interactionTimeoutMs: 60_000, output: join(tmpdir(), `orbital-m8-${Date.now()}`) };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === "--trials") options.trials = Number(argv[++index]);
    else if (key === "--idle-ms") options.idleMs = Number(argv[++index]);
    else if (key === "--timeout-ms") options.timeoutMs = Number(argv[++index]);
    else if (key === "--interaction-timeout-ms") options.interactionTimeoutMs = Number(argv[++index]);
    else if (key === "--out") options.output = resolve(argv[++index]);
    else if (key === "--tauri") options.tauri = resolve(argv[++index]);
    else if (key === "--electron") options.electron = resolve(argv[++index]);
    else if (key === "--tauri-interaction") options.tauriInteraction = resolve(argv[++index]);
    else if (key === "--electron-interaction") options.electronInteraction = resolve(argv[++index]);
    else throw new Error(`Unknown option ${key}`);
  }
  if (!options.tauri || !options.electron) throw new Error("Usage: node scripts/tauri2/m8-benchmark.mjs --tauri <app> --electron <app>");
  if (!Number.isInteger(options.trials) || options.trials < 1) throw new Error("--trials must be a positive integer");
  mkdirSync(options.output, { recursive: true, mode: 0o700 });
  return options;
}

export async function benchmark(options) {
  const result = {
    schema: "orbital.m8.02.v1",
    platform: { os: process.platform, arch: process.arch, node: process.version },
    options: { trials: options.trials, idleMs: options.idleMs, timeoutMs: options.timeoutMs, interactionTimeoutMs: options.interactionTimeoutMs },
    bundles: {},
    trials: [],
  };
  for (const [shell, bundle] of [["tauri", options.tauri], ["electron", options.electron]]) {
    if (!existsSync(bundle)) {
      result.bundles[shell] = { status: "NOT_RUN", reason: `bundle does not exist: ${bundle}` };
      continue;
    }
    result.bundles[shell] = { status: "READY", path: bundle, bytes: uniqueBundleBytes(bundle), executable: appExecutable(bundle) };
    for (let trial = 1; trial <= options.trials; trial += 1) {
      try {
        result.trials.push(await runTrial(shell, bundle, options[`${shell}Interaction`], trial, options));
      } catch (error) {
        result.trials.push({ shell, trial, status: "NOT_RUN", reason: error.message });
      }
    }
  }
  result.editReload = Object.fromEntries(["tauri", "electron"].map((shell) => {
    const rows = result.trials.filter((trial) => trial.shell === shell && trial.editReload?.status === "PASS");
    return [shell, rows.length ? { status: "PASS", peakRssKiB: Math.max(...rows.map((row) => row.editReload.peakRssKiB)), samples: rows.length } : { status: "NOT_RUN", reason: "no interaction samples" }];
  }));
  return result;
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  try {
    const result = await benchmark(parseArgs(process.argv.slice(2)));
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
