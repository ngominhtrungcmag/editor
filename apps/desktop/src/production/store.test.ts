/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ProductionStore } from "./store";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function contract(id: string) {
  return { id, scene: "main", start: 0, end: 10, requirements: [], subjects: [] };
}

describe("ProductionStore", () => {
  it("keeps SQL column names mapped to the public camel-case rows after restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbital-production-store-"));
    dirs.push(dir);
    const file = join(dir, "production.sqlite");
    const first = new ProductionStore(file);
    const created = first.create(dir, { objective: "test" }, "revision-1", [{ id: "shot-1", contract: contract("shot-1") }]);
    first.close();

    const second = new ProductionStore(file);
    expect(second.production(created.id)).toMatchObject({ sourceRevision: "revision-1", contractHash: expect.any(String) });
    expect(second.shots(created.id)[0]).toMatchObject({ id: "shot-1", productionId: created.id, sourceRevision: "revision-1" });
    second.close();
  });

  it("scopes shot identifiers to their production", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbital-production-store-"));
    dirs.push(dir);
    const store = new ProductionStore(join(dir, "production.sqlite"));
    const first = store.create(join(dir, "one"), {}, "a", [{ id: "shot-1", contract: contract("shot-1") }]);
    const second = store.create(join(dir, "two"), {}, "b", [{ id: "shot-1", contract: contract("shot-1") }]);

    expect(store.shot(first.id, "shot-1").productionId).toBe(first.id);
    expect(store.shot(second.id, "shot-1").productionId).toBe(second.id);
  });

  it("deduplicates identical artifacts and rejects a tampered artifact on read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbital-production-store-"));
    dirs.push(dir);
    const store = new ProductionStore(join(dir, "production.sqlite"), join(dir, "artifacts"));
    const bytes = new Uint8Array([1, 2, 3]);
    const first = store.artifact(bytes);
    const second = store.artifact(bytes);
    expect(second).toEqual(first);
    await writeFile(first.path, new Uint8Array([9, 9, 9]));
    expect(() => store.readArtifact(first.path, first.hash)).toThrow("Artifact hash mismatch");
  });

  it("turns an unfinished job into an interrupted job in a new store instance", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbital-production-store-"));
    dirs.push(dir);
    const file = join(dir, "production.sqlite");
    const first = new ProductionStore(file);
    const created = first.create(dir, {}, "a", [{ id: "shot-1", contract: contract("shot-1") }]);
    first.startJob(created.id, "shot-1", "render", "PREVIEW_RENDER");
    first.close();

    const second = new ProductionStore(file);
    expect(second.interrupted(created.id)).toHaveLength(1);
    second.close();
  });

  it("does not allow approval without the complete passing gate set", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbital-production-store-"));
    dirs.push(dir);
    const store = new ProductionStore(join(dir, "production.sqlite"));
    const production = store.create(dir, {}, "revision-1", [{ id: "shot-1", contract: contract("shot-1") }]);
    store.setProduction(production.id, "PLAN_REVIEW");
    store.approvePlan(production.id, "state-hash");
    store.setShot(production.id, "shot-1", "PREVIEW_RENDER");
    store.setShot(production.id, "shot-1", "VISUAL_REVIEW");
    store.setShot(production.id, "shot-1", "MOTION_REVIEW");
    expect(() => store.setShot(production.id, "shot-1", "APPROVED")).toThrow("Illegal shot transition");
    store.close();
  });

  it("allows a new production after cancellation without hiding the old one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orbital-production-store-"));
    dirs.push(dir);
    const store = new ProductionStore(join(dir, "production.sqlite"));
    const first = store.create(dir, {}, "a", [{ id: "shot-1", contract: contract("shot-1") }]);
    store.setProduction(first.id, "CANCELLED");
    const second = store.create(dir, {}, "b", [{ id: "shot-1", contract: contract("shot-1") }]);
    expect(second.id).not.toBe(first.id);
  });
});

it("takes completed facts and evidence only from the latest successful render", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orbital-production-store-"));
  dirs.push(dir);
  const store = new ProductionStore(join(dir, "production.sqlite"), join(dir, "artifacts"));
  try {
    const production = store.create(dir, {}, "a", [{ id: "shot", contract: contract("shot") }]);
    const one = store.startJob(production.id, "shot", "render", "PLANNED");
    store.saveFacts(production.id, "shot", one.id, { points: [1] });
    store.finishJob(one.id, "succeeded");
    const two = store.startJob(production.id, "shot", "render", "VISUAL_REVIEW");
    store.saveFacts(production.id, "shot", two.id, { points: [2] });
    store.finishJob(two.id, "failed");
    expect(store.facts(production.id, "shot")).toEqual({ points: [1] });
  } finally {
    store.close();
  }
});
