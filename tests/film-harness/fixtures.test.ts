import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { CreativeIntent, ShotContract } from "../../packages/dapi/src/production";

const fixtures = fileURLToPath(new URL("./fixtures", import.meta.url));

it("keeps every benchmark plan within the production contracts", async () => {
  const names = (await readdir(fixtures, { withFileTypes: true })).filter((entry) => entry.isDirectory());
  for (const entry of names) {
    const plan = JSON.parse(await readFile(join(fixtures, entry.name, "plan.json"), "utf8"));
    expect(CreativeIntent.safeParse(plan.intent), entry.name).toMatchObject({ success: true });
    for (const shot of plan.shots) expect(ShotContract.safeParse(shot), `${entry.name}/${shot.id}`).toMatchObject({ success: true });
  }
});
