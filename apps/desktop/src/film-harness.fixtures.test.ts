import { mkdtemp, readdir, rm, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => tmpdir() },
  dialog: {},
  shell: {},
  ipcMain: { on: () => {} },
}));

const { compileProject } = await import("./projects");

const fixtureRoot = resolve(process.cwd(), "../../tests/film-harness/fixtures");
const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

it("compiles every film harness fixture", async () => {
  const entries = await readdir(fixtureRoot, { withFileTypes: true });
  for (const entry of entries.filter((item) => item.isDirectory())) {
    const source = join(fixtureRoot, entry.name);
    const dir = await mkdtemp(join(tmpdir(), "film-harness-"));
    temporary.push(dir);
    await cp(source, dir, { recursive: true });
    await cp(resolve(process.cwd(), "../../node_modules/three"), join(dir, "node_modules/three"), { recursive: true });
    const result = await compileProject(dir);
    expect(result, `${entry.name}: ${JSON.stringify(result)}`).toMatchObject({ ok: true });
  }
});
