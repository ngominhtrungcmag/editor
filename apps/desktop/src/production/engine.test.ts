/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, expect, it } from "vitest";
import { ProductionEngine } from "./engine";
import { ProductionStore } from "./store";
import type { CreativeIntent, ProductionFramesRequest, ReviewRequest, ShotContract } from "@orbital/dapi";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
const requirement = { id: "center", gate: "G3", text: "The red square is centered", severity: "major" } as const;
const intent: CreativeIntent = { objective: "Place a square", audience: "test", narrative: "square", direction: {}, palette: [], typography: [], mandatory: [requirement], preferences: [], prohibitions: [], references: [], delivery: { width: 12, height: 8, fps: 4, durationSeconds: 2, audio: false } };
const shot: ShotContract = { id: "shot", scene: "main", start: 0, end: 8, purpose: "test", subjects: [{ id: "dot", node: "dot", description: "red square" }], requirements: [requirement], checks: [{ id: "position", kind: "position", subject: "dot", at: 0, x: 0.5, y: 0.5, tolerance: 0.01, severity: "major" }], keyframes: [2], continuity: [], allowedDeviations: [], forbidden: [], references: [] };

function png(x: number): Uint8Array {
  const rows = Buffer.alloc(8 * (1 + 12 * 3));
  for (let row = 0; row < 8; row++) for (let col = 0; col < 12; col++) rows[row * 37 + 1 + col * 3] = Math.abs(col - 12 * x) <= 1 && Math.abs(row - 4) <= 1 ? 255 : 0;
  function chunk(type: string, data: Buffer) {
    const body = Buffer.concat([Buffer.from(type), data]);
    const head = Buffer.alloc(4), tail = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  }
  const header = Buffer.from([0, 0, 0, 12, 0, 0, 0, 8, 8, 2, 0, 0, 0]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

async function setup(initial = "wrong") {
  const root = await mkdtemp(join(tmpdir(), "production-engine-"));
  const dir = join(root, "project");
  await mkdir(dir);
  const source = join(dir, "scene.tsx");
  await writeFile(source, initial);
  const calls: ProductionFramesRequest[] = [];
  const reviews: ReviewRequest[] = [];
  const signal = new AbortController().signal;
  const db = join(root, "production.sqlite"), artifacts = join(root, "artifacts");
  let store = new ProductionStore(db, artifacts);
  const deps: ConstructorParameters<typeof ProductionEngine>[1] = {
    version: "test",
    confirm: async () => true,
    async frames(req, projectDir) {
      calls.push(req);
      const x = (await readFile(join(projectDir, "scene.tsx"), "utf8")).includes("wrong") ? 0.82 : 0.5;
      const points = req.track ? Array.from({ length: req.track.to - req.track.from }, (_, index) => ({ frame: req.track!.from + index, visible: true, x, y: 0.5, width: 0.2, height: 0.25, opacity: 1, order: 1 })) : [];
      return { images: req.frames.map(frame => ({ frame, png: png(x) })), width: 12, height: 8, fps: 4, durationInFrames: 8, issues: [], tracks: req.track ? [{ subject: "dot", found: true, points }] : [], fullFrameImages: [], uniformity: req.frames.map(frame => ({ frame, share: 0.9 })), camera: [] };
    },
    async videoFrames() { throw new Error("No final export in this test"); },
    reviewer: { async review(request) {
      reviews.push(request);
      return { status: "reviewed", reviewer: { id: "script", model: "test", version: "1" }, usage: { inputTokens: 50 }, answer: { verdicts: request.requirements.map(item => ({ requirementId: item.id, verdict: "pass", observation: "A square against a dark background", frame: 0, region: null, repair: null, confidence: 1 })), otherDefects: [] } };
    } },
  };
  let engine = new ProductionEngine(store, deps);
  cleanups.push(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  await engine.run({ operation: "create", dir, intent }, signal);
  const planned = await engine.run({ operation: "plan", dir, shots: [shot] }, signal);
  await engine.approvePlan(dir, planned.stateHash as string);
  return {
    root, dir, source, calls, reviews, deps, signal,
    get engine() { return engine; }, get store() { return store; },
    restart() { store.close(); store = new ProductionStore(db, artifacts); engine = new ProductionEngine(store, deps); },
    shot(operation: string) { return engine.shot({ operation, dir, shotId: "shot" }, signal); },
  };
}

it("persistently rejects wrong pixels, approves the repaired scene, and invalidates a changed source", async () => {
  const fixture = await setup();
  await fixture.shot("render");
  expect(fixture.calls.map(call => call.frames)).toEqual([[], [0, 1, 2, 3, 4, 5, 6, 7]]);
  fixture.restart();
  const wrong = await fixture.shot("review");
  expect(wrong.shots).toMatchObject([{ state: "REVISION", retries: 1 }]);
  expect(wrong.gates).toContainEqual(expect.objectContaining({ gate: "G3", status: "FAIL", defects: [expect.objectContaining({ id: "check:position", frame: 0, measured: "x=0.82, y=0.5", expected: "x=0.5, y=0.5 ± 0.01", repair: "Move 0.32 of the width to the left" })] }));
  expect((await fixture.shot("review")).shots).toMatchObject([{ state: "REVISION", retries: 1 }]);
  expect(fixture.reviews).toHaveLength(1);
  await writeFile(fixture.source, "fixed");
  await fixture.shot("render");
  expect((await fixture.shot("review")).shots).toMatchObject([{ state: "APPROVED", retries: 1 }]);
  await writeFile(fixture.source, "fixed\n// unrelated edit");
  expect((await fixture.engine.run({ operation: "status", dir: fixture.dir }, fixture.signal)).shots).toMatchObject([{ state: "STALE" }]);
  expect((await fixture.shot("render")).shots).toMatchObject([{ state: "APPROVED" }]);
  expect(fixture.reviews).toHaveLength(2);
});

it("rejects a tampered stored frame and mismatched project id", async () => {
  const fixture = await setup("fixed");
  await fixture.shot("render");
  const production = fixture.store.byProject(await import("node:fs/promises").then(fs => fs.realpath(fixture.dir)))!;
  const record = fixture.store.latestRender(production.id, "shot")!.evidence[0]!;
  await writeFile(record.artifact, "tampered");
  await expect(fixture.shot("review")).rejects.toThrow(/artifact/i);
  expect(fixture.store.shot(production.id, "shot").state).toBe("VISUAL_REVIEW");
  await expect(fixture.engine.view(fixture.root, production.id)).rejects.toThrow(/project/i);
});
