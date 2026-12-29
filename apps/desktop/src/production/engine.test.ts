/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, mkdir, realpath, rm, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { unavailableReviewer, ProductionEngine } from "./engine";
import { ProductionStore } from "./store";
import type { CreativeIntent, ProductionFramesRequest, ReviewRequest, ShotContract } from "@orbital/dapi";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => "0.0.0" },
  dialog: {},
  shell: {},
  ipcMain: { on: () => {} },
}));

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

async function setup(initial = "wrong", contracts = [shot]) {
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
      return { images: req.frames.map(frame => ({ frame, png: png(x) })), width: 12, height: 8, fps: 4, durationInFrames: 8, issues: [], tracks: req.track ? [{ subject: "dot", found: true, points }] : [], fullFrameImages: [], uniformity: req.frames.map(frame => ({ frame, share: 0.9 })), camera: [], frameHashes: [], remoteSources: [] };
    },
    async videoFrames() { throw new Error("No final export in this test"); },
    async compare() { throw new Error("No final export in this test"); },
    reviewer: { async review(request) {
      reviews.push(request);
      return { status: "reviewed", reviewer: { id: "script", model: "test", version: "1" }, usage: { inputTokens: 50 }, answer: { verdicts: request.requirements.map(item => ({ requirementId: item.id, verdict: "pass", observation: "A square against a dark background", frame: 0, region: null, repair: null, confidence: 1 })), otherDefects: [] } };
    } },
  };
  let engine = new ProductionEngine(store, deps);
  cleanups.push(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  await engine.run({ operation: "create", dir, intent }, signal);
  const planned = await engine.run({ operation: "plan", dir, shots: contracts }, signal);
  await engine.approvePlan(dir, planned.stateHash as string);
  return {
    root, dir, source, calls, reviews, deps, signal,
    get engine() { return engine; }, get store() { return store; },
    restart() { store.close(); store = new ProductionStore(db, artifacts); engine = new ProductionEngine(store, deps); },
    shot(operation: string, shotId = "shot") { return engine.shot({ operation, dir, shotId }, signal); },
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
  const production = fixture.store.byProject(await realpath(fixture.dir))!;
  const record = fixture.store.latestRender(production.id, "shot")!.evidence[0]!;
  await writeFile(record.artifact, "tampered");
  await expect(fixture.shot("review")).rejects.toThrow(/artifact/i);
  expect(fixture.store.shot(production.id, "shot").state).toBe("VISUAL_REVIEW");
  await expect(fixture.engine.view(fixture.root, production.id)).rejects.toThrow(/project/i);
  await expect(fixture.engine.readEvidence(fixture.root, record.id)).rejects.toThrow(/project/i);
});

it("retries transient reviews at most three times on the same evidence, even after restart", async () => {
  const fixture = await setup("fixed");
  await fixture.shot("render");
  let calls = 0;
  fixture.deps.reviewer = { async review() { calls++; return { status: "failed", reason: "timeout", message: "Deadline" }; } };
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt === 1) fixture.restart();
    expect((await fixture.shot("review")).shots).toMatchObject([{ state: "NEEDS_HUMAN_REVIEW", retries: 0 }]);
  }
  expect(calls).toBe(4);
});

it("can retry a malformed review to approval and shows the real evidence IDs", async () => {
  const fixture = await setup("fixed");
  await fixture.shot("render");
  const reviewer = fixture.deps.reviewer;
  fixture.deps.reviewer = { async review(request, signal) {
    const result = await reviewer.review(request, signal);
    if (result.status === "reviewed") result.answer.verdicts.length = 0;
    return result;
  } };
  expect((await fixture.shot("review")).shots).toMatchObject([{ state: "NEEDS_HUMAN_REVIEW" }]);
  fixture.deps.reviewer = reviewer;
  const reviewed = await fixture.shot("review");
  expect(reviewed.shots).toMatchObject([{ state: "APPROVED" }]);
  const view = (await fixture.engine.view(fixture.dir))!;
  const evidence = view.shots[0]!.render!.pictures.map(picture => picture.evidenceId);
  expect(reviewed.gates).toContainEqual(expect.objectContaining({ gate: "G2", evidence }));
});

it("rejects non-PNG references before replacing an approved plan", async () => {
  const fixture = await setup("fixed");
  await writeFile(join(fixture.dir, "look.jpg"), "not png");
  await expect(fixture.engine.run({ operation: "plan", dir: fixture.dir, shots: [{ ...shot, references: [{ path: "look.jpg", kind: "reference" }] }] }, fixture.signal)).rejects.toThrow("must be a PNG");
  expect((await fixture.engine.view(fixture.dir))?.state).toBe("SHOTS");
});

it("cancels an active render and answers status without waiting for it", async () => {
  const fixture = await setup("fixed");
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  fixture.deps.frames = async (_request, _project, signal) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    started();
  });
  const render = fixture.shot("render");
  const rejected = expect(render).rejects.toMatchObject({ code: "canceled" });
  await running;
  expect(await fixture.engine.run({ operation: "status", dir: fixture.dir }, fixture.signal)).toMatchObject({ running: { kind: "render" }, shots: [{ state: "PLANNED" }] });
  await fixture.engine.run({ operation: "cancel", dir: fixture.dir }, fixture.signal);
  await rejected;
  expect((await fixture.engine.view(fixture.dir))?.shots[0]?.state).toBe("PLANNED");
});

it("resumes an interrupted render with a new store without resetting unrelated state", async () => {
  const fixture = await setup("fixed");
  const { id } = (await fixture.engine.view(fixture.dir))!;
  const job = fixture.store.startJob(id, "shot", "render", "PLANNED");
  fixture.restart();
  expect(await fixture.engine.run({ operation: "resume", dir: fixture.dir }, fixture.signal)).toMatchObject({ resumed: [job.id], interrupted: [], shots: [{ state: "VISUAL_REVIEW" }] });
});

it("rejects evidence when the source changes during render", async () => {
  const fixture = await setup("fixed");
  const draw = fixture.deps.frames;
  fixture.deps.frames = async (request, dir, signal) => {
    const result = await draw(request, dir, signal);
    if (request.frames.length) await writeFile(fixture.source, "changed during capture");
    return result;
  };
  await expect(fixture.shot("render")).rejects.toThrow(/source changed/i);
  expect((await fixture.engine.view(fixture.dir))?.shots[0]).toMatchObject({ state: "PLANNED", render: null });
});

it("holds a retry loop across changed sources and only increases the budget on human grant", async () => {
  const fixture = await setup();
  for (let attempt = 0; attempt < 3; attempt++) {
    await writeFile(fixture.source, `wrong ${attempt}`);
    await fixture.shot("render");
    await fixture.shot("review");
  }
  const blocked = (await fixture.engine.view(fixture.dir))!;
  expect(blocked.shots[0]).toMatchObject({ state: "BLOCKED", retries: { used: 3, budget: 5 }, decisions: { grantRetries: true } });
  await writeFile(fixture.source, "fixed");
  await expect(fixture.shot("render")).rejects.toThrow(/blocked/i);
  const view = (await fixture.engine.view(fixture.dir))!;
  const granted = await fixture.engine.grantRetries(fixture.dir, "shot", view.stateHash);
  expect(granted.shots[0]).toMatchObject({ state: "REVISION", retries: { used: 3, budget: 10 } });
  await fixture.shot("render");
  expect((await fixture.shot("review")).shots).toMatchObject([{ state: "APPROVED" }]);
});

it("records an opaque reference copy as a G2 defect before approval", async () => {
  const fixture = await setup("fixed");
  await writeFile(join(fixture.dir, "reference.png"), png(0.5));
  await writeFile(join(fixture.dir, "copy.png"), png(0.5));
  const planned = await fixture.engine.run({ operation: "plan", dir: fixture.dir, shots: [{ ...shot, references: [{ path: "reference.png", kind: "reference" }] }] }, fixture.signal);
  await fixture.engine.approvePlan(fixture.dir, planned.stateHash as string);
  const draw = fixture.deps.frames;
  fixture.deps.frames = async (request, project, signal) => {
    const result = await draw(request, project, signal);
    result.fullFrameImages = request.frames.map(frame => ({ frame, node: "overlay", assetPath: "copy.png", order: 5, topmost: true, opacity: 1 }));
    return result;
  };
  await fixture.shot("render");
  expect((await fixture.shot("review")).gates).toContainEqual(expect.objectContaining({ gate: "G2", status: "FAIL", defects: expect.arrayContaining([expect.objectContaining({ severity: "critical" })]) }));
});

it("restores text from a checkpoint, saves the prior version, and lists extra files", async () => {
  const fixture = await setup("fixed");
  await fixture.shot("render");
  await fixture.shot("review");
  const original = (await fixture.engine.view(fixture.dir))!.checkpoints[0]!;
  await writeFile(fixture.source, "now wrong");
  await writeFile(join(fixture.dir, "extra.ts"), "keep");
  const view = (await fixture.engine.view(fixture.dir))!;
  const restored = await fixture.engine.restoreCheckpoint(fixture.dir, original.id, view.stateHash);
  expect(await readFile(fixture.source, "utf8")).toBe("fixed");
  expect(await readFile(join(fixture.dir, "extra.ts"), "utf8")).toBe("keep");
  expect(restored.history).toContainEqual(expect.objectContaining({ kind: "checkpoint_restored", text: expect.stringContaining("extra.ts") }));
  const saved = fixture.store.checkpointFiles(restored.checkpoints[0]!.id, view.id);
  expect(Buffer.from(saved["scene.tsx"]!, "base64").toString()).toBe("now wrong");
});

it.skipIf(process.platform === "win32")("rejects a checkpoint destination through an external symlink", async () => {
  const fixture = await setup("fixed");
  const outside = join(fixture.root, "outside.ts");
  await writeFile(outside, "outside");
  await symlink(outside, join(fixture.dir, "link.ts"));
  const current = (await fixture.engine.view(fixture.dir))!;
  const id = fixture.store.checkpoint(current.id, null, current.sourceRevision, { "link.ts": Buffer.from("replace").toString("base64") });
  const view = (await fixture.engine.view(fixture.dir))!;
  await expect(fixture.engine.restoreCheckpoint(fixture.dir, id, view.stateHash)).rejects.toThrow(/link/i);
  expect(await readFile(outside, "utf8")).toBe("outside");
});

async function withExport(contracts = [shot]) {
  const fixture = await setup("fixed", contracts);
  for (const contract of contracts) {
    await fixture.shot("render", contract.id);
    await fixture.shot("review", contract.id);
  }
  const path = join(fixture.root, "export.mp4");
  await writeFile(path, "correct video");
  fixture.deps.decodeImage = bytes => ({ width: 1, height: 1, pixels: Uint8Array.of(Buffer.from(bytes).equals(Buffer.from(png(0.5))) ? 255 : 0, 0, 0, 255) });
  const copies = new Set<string>();
  fixture.deps.videoFrames = async req => {
    expect(req.path).not.toBe(path);
    copies.add(req.path);
    const good = (await readFile(req.path, "utf8")) === "correct video";
    await writeFile(path, "changed after copy");
    return { images: req.frames.map(frame => ({ frame, png: png(good ? 0.5 : 0.82) })), width: 12, height: 8, fps: 4, durationSeconds: 2, hasAudio: false };
  };
  return Object.assign(fixture, { path, copies, finalize: () => fixture.engine.run({ operation: "finalize", dir: fixture.dir, path }, fixture.signal) });
}

it("verifies and approves the stored export even when the supplied path changes", async () => {
  const fixture = await withExport();
  await expect(fixture.engine.approveFinal(fixture.dir, "fake")).rejects.toThrow(/no verified/i);
  await fixture.finalize();
  const view = (await fixture.engine.view(fixture.dir))!;
  expect(view.decisions.approveFinal).toBe(true);
  expect(view.gates.map(gate => gate.status)).toEqual(["NOT_APPLICABLE", "PASS", "PASS"]);
  expect(fixture.copies.size).toBe(1);
  expect((await fixture.engine.approveFinal(fixture.dir, view.stateHash)).state).toBe("APPROVED");
});

it.each(["different", "no decoder", "null decoder", "tampered copy"])("blocks final approval: %s", async mode => {
  const fixture = await withExport();
  if (mode === "different") await writeFile(fixture.path, "wrong video");
  if (mode === "no decoder") delete fixture.deps.decodeImage;
  if (mode === "null decoder") fixture.deps.decodeImage = () => null;
  await fixture.finalize();
  const view = (await fixture.engine.view(fixture.dir))!;
  if (mode === "tampered copy") {
    await writeFile([...fixture.copies][0]!, "tampered");
    await expect(fixture.engine.approveFinal(fixture.dir, view.stateHash)).rejects.toThrow(/artifact/i);
  } else {
    expect(view.gates.find(gate => gate.gate === "G8")?.status).toBe(mode === "different" ? "FAIL" : "BLOCKED");
    expect(view.decisions.approveFinal).toBe(false);
  }
});

it("fails an export with a small foreign box on an approved frame", async () => {
  const fixture = await withExport();
  const picture = (box: boolean) => {
    const pixels = new Uint8Array(1280 * 720 * 4);
    if (box) for (let y = 330; y < 370; y++) pixels.fill(255, (y * 1280 + 600) * 4, (y * 1280 + 700) * 4);
    return { width: 1280, height: 720, pixels };
  };
  let decoded = 0;
  fixture.deps.decodeImage = () => picture(decoded++ % 2 === 1);
  await fixture.finalize();
  expect((await fixture.engine.view(fixture.dir))!.gates.find(gate => gate.gate === "G8")?.status).toBe("FAIL");
});

it("lets a person settle continuity no reviewer could, never a failed file check", async () => {
  const contracts = [{ ...shot, continuity: [{ key: "look", state: "red" }] }, { ...shot, id: "alternate", continuity: [{ key: "look", state: "red" }] }];
  for (const good of [true, false]) {
    const fixture = await withExport(contracts);
    if (!good) await writeFile(fixture.path, "wrong video");
    fixture.deps.reviewer = unavailableReviewer;
    const asked: string[] = [];
    fixture.deps.confirm = async (_title, detail) => { asked.push(detail); return true; };
    await fixture.finalize();
    const view = (await fixture.engine.view(fixture.dir))!;
    expect(view.gates[0]).toMatchObject({ gate: "G6", status: "NEEDS_HUMAN_REVIEW" });
    expect(view.decisions.approveFinal).toBe(good);
    if (good) {
      expect((await fixture.engine.approveFinal(fixture.dir, view.stateHash)).state).toBe("APPROVED");
      expect(asked[0]).toMatch(/no reviewer settled continuity/i);
    } else await expect(fixture.engine.approveFinal(fixture.dir, view.stateHash)).rejects.toThrow(/no verified/i);
  }
});

it("blocks finalization on a continuity conflict between approved shots", async () => {
  const fixture = await withExport([{ ...shot, continuity: [{ key: "look", state: "red" }] }, { ...shot, id: "alternate", continuity: [{ key: "look", state: "blue" }] }]);
  const reviewer = fixture.deps.reviewer;
  fixture.deps.reviewer = { async review(request, signal) {
    expect(request.images.map(image => image.label)).toContain("Approved continuity anchor: alternate, shot frame 0");
    const outcome = await reviewer.review(request, signal);
    if (outcome.status === "reviewed") outcome.answer.verdicts[0]!.verdict = "fail";
    return outcome;
  } };
  await fixture.finalize();
  const view = (await fixture.engine.view(fixture.dir))!;
  expect(view.state).toBe("BLOCKED");
  expect(view.gates).toMatchObject([{ gate: "G6", status: "FAIL" }]);
  expect(fixture.copies.size).toBe(0);
});
