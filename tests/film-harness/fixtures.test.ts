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
    const allRequirements = new Set<string>(plan.intent.mandatory.map((item: { id: string }) => item.id));
    const allChecks = new Set<string>();
    for (const shot of plan.shots) {
      expect(ShotContract.safeParse(shot), `${entry.name}/${shot.id}`).toMatchObject({ success: true });
      shot.requirements.forEach((item: { id: string }) => allRequirements.add(item.id));
      shot.checks.forEach((item: { id: string }) => allChecks.add(item.id));
    }
    for (const variant of ["correct", "wrong", ...(entry.name === "shot-2-regression" ? ["repaired"] : [])]) {
      const source = await readFile(join(dir, "variants", variant, "index.tsx"), "utf8");
      expect(sources.has(source), `${entry.name}/${variant} duplicates another fixture`).toBe(false);
      sources.add(source);
      expect(source.length).toBeGreaterThan(200);
    }
    const truth = JSON.parse(await readFile(join(dir, "truth.json"), "utf8"));
    for (const verdict of [truth.correct, truth.wrong, truth.repair].filter(Boolean)) {
      if (verdict.requirement) expect(allRequirements.has(verdict.requirement), `${entry.name}/${verdict.requirement}`).toBe(true);
      if (verdict.check) expect(allChecks.has(verdict.check), `${entry.name}/${verdict.check}`).toBe(true);
    }
    expect(truth.wrong.approved).toBe(false);
  }
  expect(sources.size).toBe(names.length * 2 + 1);
});
