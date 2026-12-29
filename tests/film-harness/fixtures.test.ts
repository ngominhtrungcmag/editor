// SPDX-License-Identifier: MPL-2.0
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { CreativeIntent, ShotContract } from "../../packages/dapi/src/production";

const fixtures = fileURLToPath(new URL("./fixtures", import.meta.url));

it("keeps every benchmark plan within the production contracts", async () => {
  const names = (await readdir(fixtures, { withFileTypes: true })).filter((entry) => entry.isDirectory());
  const sources = new Set<string>();
  for (const entry of names) {
    const dir = join(fixtures, entry.name);
    const plan = JSON.parse(await readFile(join(dir, "plan.json"), "utf8"));
    expect(CreativeIntent.safeParse(plan.intent), entry.name).toMatchObject({ success: true });
    const shots: ShotContract[] = ShotContract.array().min(1).parse(plan.shots);
    const truth = JSON.parse(await readFile(join(dir, "truth.json"), "utf8"));
    const correct = await readFile(join(dir, "index.tsx"), "utf8");
    const variants = await readdir(join(dir, "variants"));
    expect(variants.sort()).toEqual(Object.keys(truth).sort());
    for (const variant of variants) {
      const source = await readFile(join(dir, "variants", variant, "index.tsx"), "utf8");
      expect(sources.has(source), `${entry.name}/${variant} duplicates another fixture`).toBe(false);
      sources.add(source);
      for (const shot of shots) {
        expect(source).toContain(`<scene id="${shot.scene}"`);
        for (const subject of shot.subjects) {
          expect(source).toContain(`id="${subject.node}"`);
          if (subject.object3d) expect(source).toContain(`.name = "${subject.object3d}"`);
        }
      }
      const verdict = truth[variant];
      expect(verdict.approved).toBe(variant === "correct");
      if (verdict.approved) {
        expect(source).toBe(correct);
        continue;
      }
      const shot = shots.find(s => s.id === verdict.shot)!;
      expect(shot).toBeDefined();
      expect(verdict.check ?? verdict.requirement ?? verdict.continuity).toBeTruthy();
      if (verdict.requirement) expect(shot.requirements.some(r => r.id === verdict.requirement)).toBe(true);
      if (verdict.continuity) expect(shots.filter(s => s.continuity.some(c => c.key === verdict.continuity))).toHaveLength(2);
      if (verdict.check) {
        const check = shot.checks.find(c => c.id === verdict.check)!;
        expect(check).toBeDefined();
        expect(verdict.gate).toBe(["moves", "max-step"].includes(check.kind) ? "G5" : "G3");
      }
      if (entry.name === "one-frame-jump") expect(shot.keyframes).not.toContain(61);
    }
    expect(truth.wrong.approved).toBe(false);
  }
  expect(sources.size).toBe(31);
});
