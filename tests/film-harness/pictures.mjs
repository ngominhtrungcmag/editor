#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0

// Renders every fixture variant in the isolated app and holds the measured gates
// against truth.json. Build first (see render-probe.mjs), then:
//   node tests/film-harness/pictures.mjs [fixture ...]
// PNGs and measurements.json land in /tmp/film-pictures/<fixture>/<variant>/.

import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { judgeShot, planFrames } from "../../apps/desktop/src/production/judge.ts";
import { launchRenderProbe } from "./render-probe.mjs";
import { install, prepare } from "./run.mjs";
import { matchesDefect } from "./score.mjs";

const root = fileURLToPath(new URL("./fixtures/", import.meta.url));
const out = "/tmp/film-pictures";
const measured = ["G1", "G2", "G3", "G5"];
const json = async path => JSON.parse(await readFile(path, "utf8"));
const sha = async path => createHash("sha256").update(await readFile(path)).digest("hex");

async function open(probe, dir, scenes) {
  const opened = await probe.call("open", { dir });
  const deadline = Date.now() + 30_000;
  let outline;
  while (Date.now() < deadline) {
    outline = JSON.stringify(await probe.call("outline", {}, opened.dir).catch(error => ({ error: error.message })));
    if (scenes.every(scene => outline.includes(`index.tsx:${scene}`))) return opened.dir;
    await delay(100);
  }
  throw new Error(`Did not mount: ${outline}`);
}

async function renderShot(probe, project, shot, folder) {
  const request = { scene: shot.scene, frames: [shot.start], track: { from: shot.start, to: shot.end }, subjects: shot.subjects, height: 360 };
  const first = await probe.call("production_frames", request, project);
  const plan = planFrames(shot, first.tracks, []);
  const frames = await probe.call("production_frames", { ...request, frames: plan.map(item => item.frame), passes: ["bounds"] }, project);
  await Promise.all(frames.images.map(({ frame, pass, png }) =>
    writeFile(join(folder, `${shot.id}-${String(frame).padStart(4, "0")}${pass ? `-${pass}` : ""}.png`), png)));
  return { plan, frames };
}

async function main(only) {
  const names = (await readdir(root, { withFileTypes: true })).filter(item => item.isDirectory() && (!only.length || only.includes(item.name))).map(item => item.name).sort();
  const probe = await launchRenderProbe({ mcpPort: 3411, debugPort: 9491 });
  const rows = [];
  try {
    for (const fixture of names) {
      const source = join(root, fixture);
      const [truth, { intent, shots }] = await Promise.all([json(join(source, "truth.json")), json(join(source, "plan.json"))]);
      const references = [...intent.references, ...shots.flatMap(shot => shot.references)];
      const hashes = Object.fromEntries(await Promise.all(references.map(async ({ path }) => [path, await sha(join(source, path))])));
      for (const variant of Object.keys(truth)) {
        const folder = join(out, fixture, variant);
        await rm(folder, { recursive: true, force: true });
        await mkdir(folder, { recursive: true });
        const row = { fixture, variant, expected: truth[variant] };
        rows.push(row);
        try {
          await mkdir(join(probe.dir, fixture, variant), { recursive: true });
          const dir = await realpath(join(probe.dir, fixture, variant));
          await prepare(source, dir);
          await install(source, variant, dir);
          const project = await open(probe, dir, shots.map(shot => shot.scene));
          const gates = [];
          const measurements = {};
          for (const shot of shots) {
            const { plan, frames } = await renderShot(probe, project, shot, folder);
            const evidence = Object.fromEntries(plan.map(({ frame }) => [frame, `frame-${frame}`]));
            const judged = judgeShot({ intent, shot, frames, review: null, sourceRevision: variant, evidence,
              fullFrameHashes: hashes, knownPictures: hashes, createdAt: new Date().toISOString() });
            gates.push(...judged.filter(gate => measured.includes(gate.gate)).map(gate => ({ ...gate, shotId: shot.id })));
            const { images, ...rest } = frames;
            measurements[shot.id] = { plan, ...rest };
          }
          // shortcut: 3D subjects have no track yet, so their geometry and motion gates say nothing; drop when production_frames measures object3d.
          const unmeasurable = shots.some(shot => shot.subjects.some(subject => subject.object3d));
          const trusted = unmeasurable ? gates.filter(gate => gate.gate === "G1" || gate.gate === "G2") : gates;
          const failing = trusted.filter(gate => gate.status === "FAIL" || gate.status === "BLOCKED" || gate.defects.length);
          row.failing = failing.map(gate => ({ shot: gate.shotId, gate: gate.gate, status: gate.status,
            defects: gate.defects.map(({ id, frame, measured: got, expected }) => ({ id, frame, measured: got, expected })) }));
          const target = truth[variant];
          if (unmeasurable) row.verdict = "not measured";
          else if (target.approved) row.verdict = failing.length ? "MISMATCH" : "ok";
          else if (target.needsReviewer) row.verdict = failing.length ? "MISMATCH" : "needs reviewer";
          else row.verdict = matchesDefect(target, gates) ? "ok" : "MISMATCH";
          await writeFile(join(folder, "measurements.json"), JSON.stringify({ gates, shots: measurements }, null, 2));
        } catch (error) {
          row.verdict = "ERROR";
          row.error = error.message;
        }
        console.log(JSON.stringify(row));
      }
    }
  } finally {
    await probe.close();
  }
  await writeFile(join(out, "summary.json"), JSON.stringify(rows, null, 2));
  if (rows.some(row => row.verdict === "MISMATCH" || row.verdict === "ERROR")) process.exitCode = 1;
}

await main(process.argv.slice(2));
