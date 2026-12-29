#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0

// Build as described in render-probe.mjs. Run:
//   FILM_REVIEWER=scripted node tests/film-harness/slice.mjs <output-dir> [fixture]
// Omit FILM_REVIEWER to use the app's real reviewer. All results are from an
// isolated Electron app (including when the visual reviewer is scripted).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, copyFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createAppClient } from "./app-client.mjs";
import { install, prepare } from "./run.mjs";

const fixtures = ["composition-2d", "spatial-orientation-3d"];
const root = fileURLToPath(new URL("./fixtures/", import.meta.url));
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const shotFrom = (result, id) => {
  const shot = result.shots?.find((shot) => shot.id === id);
  assert(shot, `Result is missing shot ${id}`);
  return shot;
};

async function savePictures(app, dir, output, name, result, shotId) {
  assert(result.images?.length, `No ${name} render pictures were returned`);
  const prefix = join(output, name);
  await mkdir(prefix, { recursive: true });
  for (const [i, image] of result.images.entries()) {
    assert(typeof image.path === "string" && image.path, "Expected an MCP image path");
    await copyFile(image.path, join(prefix, `mcp-${String(i).padStart(2, "0")}.png`));
  }
  const { render } = shotFrom(await app.view({ dir }), shotId);
  assert(render?.pictures.length, "No persisted render pictures in the production view");
  const picture = render.pictures[0];
  const bytes = await app.readEvidence({ dir, evidenceId: picture.evidenceId });
  assert.equal(Buffer.from(bytes.subarray(0, 8)).toString("hex"), "89504e470d0a1a0a", "Persisted evidence did not contain PNG bytes");
  await writeFile(join(prefix, "stored.png"), bytes);
  return { bytes, evidenceId: picture.evidenceId };
}

async function mutateEvidence(app, dir, { bytes, evidenceId }) {
  const stored = join(app.profile, "production", "artifacts", digest(bytes));
  const original = await readFile(stored);
  assert.deepEqual(original, Buffer.from(bytes));
  const altered = Buffer.from(original);
  altered[altered.length - 1] ^= 1;
  await writeFile(stored, altered);
  try {
    await assert.rejects(app.readEvidence({ dir, evidenceId }), /artifact.*(?:hash|integrity)|hash mismatch/i);
  } finally {
    await writeFile(stored, original);
  }
  assert.deepEqual(await app.readEvidence({ dir, evidenceId }), bytes, "Evidence should be readable after restoring the original bytes");
}

export async function runSlice(app, fixture, output) {
  const source = join(root, fixture);
  const dirPath = join(app.dir, fixture);
  await mkdir(dirPath);
  const dir = await realpath(dirPath);
  await prepare(source, dir);
  const { intent, shots } = await json(join(source, "plan.json"));
  const { wrong } = await json(join(source, "truth.json"));
  const { id: shotId, scene } = shots[0];
  const shot = (operation) => app.shot({ operation, dir, shotId });
  const status = () => app.production({ operation: "status", dir });

  assert.equal((await app.production({ operation: "create", dir, intent })).state, "BRIEF");
  assert.equal((await app.production({ operation: "plan", dir, shots })).state, "PLAN_REVIEW");
  assert.equal((await app.approvePlan({ dir })).state, "SHOTS");
  const checks = await app.call("check", { id: scene });
  assert(Array.isArray(checks.issues), "The app's check tool did not return issues");
  assert.deepEqual(checks.issues.filter(({ severity }) => severity === "error"), [], "The wrong scene should pass the ordinary structural check");

  await savePictures(app, dir, output, "wrong", await shot("render"), shotId);
  const rejected = await shot("review");
  assert.equal(shotFrom(rejected, shotId).state, "REVISION");
  const gate = rejected.gates?.find(({ gate }) => gate === wrong.gate);
  const defect = gate?.defects.find(({ id, requirementId }) => id === wrong.check || requirementId === wrong.check || id.endsWith(`:${wrong.check}`));
  assert(defect, `Review did not report expected ${wrong.gate}/${wrong.check} defect`);
  const { frame, measured, expected, repair } = defect;
  assert(Number.isInteger(frame) && measured && expected && repair, "Defect lacks frame, measured, expected or repair");
  console.log(JSON.stringify({ fixture, reviewer: app.reviewer, defect: { frame, measured, expected, repair } }));

  assert.equal(shotFrom(await shot("review"), shotId).state, "REVISION", "An unchanged review should remain in REVISION");
  const before = await status();
  assert.equal(shotFrom(before, shotId).state, "REVISION");
  await app.restart();
  await app.open(dir);
  const after = await status();
  assert.equal(after.id, before.id);
  assert.equal(after.state, before.state);
  assert.equal(after.stateHash, before.stateHash, "Restart changed the saved production state");
  assert.equal(shotFrom(after, shotId).state, "REVISION");

  await install(source, "correct", dir);
  const correct = await savePictures(app, dir, output, "correct", await shot("render"), shotId);
  const repaired = await shot("review");
  assert.equal(shotFrom(repaired, shotId).state, "APPROVED", JSON.stringify(repaired.gates?.filter(({ status }) => ["FAIL", "BLOCKED", "NEEDS_HUMAN_REVIEW"].includes(status))));
  await appendFile(join(dir, "index.tsx"), "\n// Slice probe: change the source revision after approval.\n");
  assert.equal(shotFrom(await status(), shotId).state, "STALE");
  await mutateEvidence(app, dir, correct);
  return { fixture, reviewer: app.reviewer, result: "passed" };
}

async function main(output, selected) {
  assert(output, "Usage: node tests/film-harness/slice.mjs <output-dir> [composition-2d|spatial-orientation-3d]");
  assert(!selected || fixtures.includes(selected), `Unknown fixture: ${selected}`);
  const out = resolve(output);
  await mkdir(out, { recursive: true });
  const log = join(out, "calls.json");
  const journal = [];
  async function record(entry) {
    const data = entry.tool === "production:read-evidence" && entry.result?.bytes
      ? { ...entry, result: { bytes: entry.result.bytes.length, sha256: digest(Buffer.from(entry.result.bytes)) } }
      : entry;
    journal.push(data);
    await writeFile(log, `${JSON.stringify(journal, null, 2)}\n`);
    if (data.tool === "shot" && data.args?.operation === "review" && data.result?.review) {
      const { reviewer, status, answer, usage, reason, message } = data.result.review;
      console.log(JSON.stringify({ fixture, shot: data.args.shotId, review: status, reviewer, answer, usage, reason, message, elapsedMs: data.elapsedMs }));
    }
  }
  let app;
  let fixture;
  const failures = [];
  try {
    app = await createAppClient({ onCall: record });
    await record({ reviewer: app.reviewer, environment: "real isolated Electron" });
    for (fixture of selected ? [selected] : fixtures) {
      try {
        const result = await runSlice(app, fixture, join(out, fixture));
        await record(result);
        console.log(JSON.stringify(result));
      } catch (error) {
        failures.push(error);
        const result = { fixture, reviewer: app.reviewer, result: "failed", message: error.message };
        await record(result);
        console.error(JSON.stringify(result));
      }
    }
  } catch (error) {
    await record({ fixture, reviewer: app?.reviewer, result: "failed", message: error.message });
    throw error;
  } finally {
    await app?.close();
  }
  if (failures.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv[2], process.argv[3]);
}
