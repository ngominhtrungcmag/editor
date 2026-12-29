#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0

// Build as described in render-probe.mjs, plus `npm run build:agent-host -w
// @orbital/desktop` for real reviews. The final-export checks require ffmpeg. Run:
//   FILM_REVIEWER=scripted node tests/film-harness/slice.mjs <output-dir> [fixture]
// Omit FILM_REVIEWER to use the app's real reviewer. All results are from an
// isolated Electron app (including when the visual reviewer is scripted).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { appendFile, copyFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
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
  return { bytes, evidenceId: picture.evidenceId, frames: render.pictures.map(({ frame }) => frame) };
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

async function finalExport(app, dir, output, shot, sample, record) {
  const source = join(dir, "index.tsx");
  const original = await readFile(source);
  const checkpoint = (await app.view({ dir })).checkpoints.find(({ shot: id }) => id === shot.id);
  assert(checkpoint, "No approved shot checkpoint in production state");
  const exports = join(dir, "exports");
  await mkdir(exports, { recursive: true });
  const path = join(exports, "approved.mp4");
  const exportResult = await app.call("export", { id: shot.scene, path, preset: "final", noAudio: true });
  assert.equal(exportResult.path, path);
  await copyFile(path, join(output, "approved.mp4"));

  // The engine's own comparison call, timed apart from the rest of finalize.
  const compare = async (file) => {
    await app.open(dir);
    const started = performance.now();
    const result = await app.renderer("production_compare", { path: file, height: 360, shots: [{ shot: shot.id, scene: shot.scene, start: shot.start, end: shot.end, offset: 0 }] }, dir);
    const elapsedMs = Math.round(performance.now() - started);
    const worst = (key) => Math.max(...result.frames.map(({ difference }) => difference?.[key] ?? 1));
    const summary = { videoFrames: result.videoFrames, compared: result.frames.length, worstMean: worst("mean"), worstArea: worst("area"), elapsedMs };
    await record({ tool: "production_compare", args: { path: file }, result: summary });
    console.log(JSON.stringify({ compare: file, ...summary }));
  };
  await compare(path);

  const finalize = (path) => app.production({ operation: "finalize", dir, path });
  const verified = await finalize(path);
  const gates = (value) => value.gates.map(({ gate, status, reason }) => ({ gate, status, reason }));
  assert.equal(verified.state, "FINAL_REVIEW", JSON.stringify(gates(verified)));
  for (const gate of ["G8", "G9"]) assert.equal(verified.gates.find((item) => item.gate === gate)?.status, "PASS");
  const approved = await app.decide("production:approve-final", "Approve final export?", { dir, stateHash: verified.stateHash });
  assert.equal(approved.state, "APPROVED");

  // A final approval closes finalization until a new source revision. Reopen
  // via a no-picture-change edit, then exercise the engine's approval carry.
  await appendFile(source, "\n// Slice probe: a new revision without any pixel changes.\n");
  const status = async () => app.production({ operation: "status", dir });
  assert.equal(shotFrom(await status(), shot.id).state, "STALE");
  // Restarted in between: the carry-over needs frame hashes that are the same in a new process.
  await app.restart();
  await app.open(dir);
  const render = () => app.shot({ operation: "render", dir, shotId: shot.id });
  assert.equal(shotFrom(await render(), shot.id).state, "APPROVED", "The engine did not carry approval after re-rendering matching evidence");

  // A frame no picture was taken of: only a check of every frame can find the change.
  const at = Array.from({ length: shot.end - shot.start - 1 }, (_, i) => shot.start + 1 + i).find((frame) => !sample.frames.includes(frame));
  assert(Number.isSafeInteger(at), "Every frame of the shot was sampled");
  const foreign = join(exports, "foreign-box.mp4");
  const filter = `drawbox=x=96:y=84:w=48:h=48:color=magenta:t=fill:enable='eq(n,${at - shot.start})'`;
  const ffmpeg = ["-v", "error", "-i", path, "-vf", filter, "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", "-an", foreign];
  try {
    await promisify(execFile)("ffmpeg", ffmpeg);
    await record({ tool: "ffmpeg", args: ffmpeg, result: { path: foreign, frame: at } });
  } catch (error) {
    await record({ tool: "ffmpeg", args: ffmpeg, error: { message: error.message } });
    throw error;
  }
  await copyFile(foreign, join(output, "foreign-box.mp4"));
  await compare(foreign);
  const blocked = await finalize(foreign);
  assert.equal(blocked.gates.find(({ gate }) => gate === "G8")?.status, "FAIL", JSON.stringify(gates(blocked)));
  assert(blocked.gates.find(({ gate }) => gate === "G8").defects.some(({ frame }) => frame === at), "G8 did not flag the altered frame");
  assert.equal(blocked.decisions.approveFinal, false);

  const restored = await app.decide("production:restore-checkpoint", "Restore checkpoint?", { dir, checkpointId: checkpoint.id, stateHash: blocked.stateHash });
  assert.deepEqual(await readFile(source), original, "Checkpoint restoration did not put the approved text source back");
  assert.equal(shotFrom(restored, shot.id).state, "STALE", "Restoring source must not silently approve a shot");

  await app.open(dir);
  assert.equal(shotFrom(await render(), shot.id).state, "APPROVED", "The restored source did not take its approval back");
  const text = original.toString();
  const overlaid = text.replace("</scene>", `<rect id="intruder" x={96} y={84} width={48} height={48} fill="#ff00ff" start="${at}f" end="${at + 1}f" />\n      </scene>`);
  assert.notEqual(overlaid, text, "Fixture has no </scene> to add the overlay before");
  await writeFile(source, overlaid);
  assert.equal(shotFrom(await status(), shot.id).state, "STALE");
  const changed = shotFrom(await render(), shot.id);
  assert.notEqual(changed.state, "APPROVED", `An overlay on unsampled frame ${at} kept the approval`);
  console.log(JSON.stringify({ finalExport: approved.state, alteredFrame: at, G8: "FAIL", approveFinal: false, restoredShot: "STALE", carriedAfterRestart: true, overlaidShot: changed.state }));
}

export async function runSlice(app, fixture, output, { finalize = false, record = () => {} } = {}) {
  const source = join(root, fixture);
  const dirPath = join(app.dir, fixture);
  await mkdir(dirPath);
  const dir = await realpath(dirPath);
  await prepare(source, dir);
  const { intent, shots } = await json(join(source, "plan.json"));
  const { wrong } = await json(join(source, "truth.json"));
  const { id: shotId, scene } = shots[0];
  if (finalize) {
    const packagePath = join(dir, "package.json");
    const pkg = await json(packagePath);
    const { width, height, fps, audio } = intent.delivery;
    await writeFile(packagePath, JSON.stringify({ ...pkg, diffusion: { ...pkg.diffusion, export: {
      [scene]: { format: "mp4", video: { codec: "avc", resolution: Math.min(width, height), fps }, audio: { enabled: audio } },
    } } }));
  }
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
  assert.equal(shotFrom(repaired, shotId).state, "APPROVED", JSON.stringify(repaired.gates?.filter(({ status }) => ["FAIL", "BLOCKED", "NEEDS_HUMAN_REVIEW"].includes(status)).map(({ gate, status, reason }) => ({ gate, status, reason }))));
  if (finalize) await finalExport(app, dir, output, shots[0], correct, record);
  else {
    await appendFile(join(dir, "index.tsx"), "\n// Slice probe: change the source revision after approval.\n");
    assert.equal(shotFrom(await status(), shotId).state, "STALE");
  }
  await mutateEvidence(app, dir, correct);
  return { fixture, reviewer: app.reviewer, result: "passed" };
}

async function main(output, args) {
  const finalize = args.includes("--finalize");
  const [selected, extra] = args.filter((arg) => arg !== "--finalize");
  assert(output && !extra, "Usage: node tests/film-harness/slice.mjs <output-dir> [composition-2d|spatial-orientation-3d] [--finalize]");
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
        const result = await runSlice(app, fixture, join(out, fixture), { finalize, record });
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
  await main(process.argv[2], process.argv.slice(3));
}
