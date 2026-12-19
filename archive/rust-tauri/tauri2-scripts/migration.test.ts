import { expect, test } from "bun:test";
import { AGENT_TARGETS } from "../../apps/desktop/src/mcp-config";
import { replaceElectronRegistration } from "../../apps/desktop-tauri2/sidecar/settings";

const proxy = { command: "/fixture/Contents/MacOS/orbital-cli", args: ["mcp"] };
const target = (id: string) => AGENT_TARGETS.find((agent) => agent.id === id)!;

test("replaces only an exact Electron registration and leaves unrelated bytes intact", () => {
  const original = '{"integer":9007199254740993,"mcpServers":{"diffusion":{"url":"http://127.0.0.1:3274/mcp"},"other":{"headers":{"Authorization":"fixture"}}}}';
  expect(replaceElectronRegistration(original, target("cursor"), proxy, "/fixture"))
    .toBe(original.replace('{"url":"http://127.0.0.1:3274/mcp"}', JSON.stringify(proxy)));
  expect(replaceElectronRegistration(original.replace('"url":', '"env":{"SECRET":"fixture"},"url":'), target("cursor"), proxy, "/fixture"))
    .toBeNull();
  expect(replaceElectronRegistration(original.replace("127.0.0.1", "localhost"), target("cursor"), proxy, "/fixture"))
    .toBeNull();
  const duplicate = original.replace('"url":', '"url":"synthetic-secret","url":');
  expect(replaceElectronRegistration(duplicate, target("cursor"), proxy, "/fixture")).toBeNull();
  for (const command of [
    "/Applications/Orbital Studio.app/Contents/Resources/cli/bin/dapi",
    "/fixture/Applications/Diffusion Studio.app/Contents/Resources/cli/bin/dapi",
  ]) {
    const original = { command, args: ["mcp"] };
    const text = JSON.stringify({ mcpServers: { diffusion: original } });
    expect(replaceElectronRegistration(text, target("claude-desktop"), proxy, "/fixture"))
      .toBe(JSON.stringify({ mcpServers: { diffusion: proxy } }));
    expect(replaceElectronRegistration(text.replace("/cli/bin/dapi", "/cli/bin/custom"), target("claude-desktop"), proxy, "/fixture"))
      .toBeNull();
  }
  const toml = 'model = "fixture"\n[mcp_servers.diffusion]\nurl = "http://127.0.0.1:3274/mcp"\n[mcp_servers.other]\ncommand = "fixture"\n';
  expect(replaceElectronRegistration(toml, target("codex"), proxy, "/fixture"))
    .toBe(toml.replace('url = "http://127.0.0.1:3274/mcp"', `command = "${proxy.command}"\nargs = ["mcp"]`));
});

test("cutover applies only matching registrations in a disposable home", { skip: process.platform !== "darwin" }, async () => {
  const { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const settingsPath = new URL("../../apps/desktop-tauri2/sidecar/settings.ts", import.meta.url).pathname;
  const directory = await mkdtemp(join(await realpath(tmpdir()), "tauri-migration-"));
  try {
    const swap = "if (metadata.renameatx_np(";
    const bundle = await Bun.build({
      entrypoints: [settingsPath],
      target: "bun",
      define: { ORBITAL_TAURI2_CUTOVER: "true" },
      plugins: [{
        name: "simulate a writer immediately before the atomic swap",
        setup(build) {
          build.onLoad({ filter: /\/sidecar\/settings\.ts$/ }, async ({ path }) => {
            const source = await readFile(path, "utf8");
            expect(source.split(swap)).toHaveLength(2);
            return { loader: "ts", contents: source.replace(swap, `await raceWriter?.(path);\n${swap}`) +
              "\nlet raceWriter;\nexport const setRaceWriter = (writer) => { raceWriter = writer; };\n" };
          });
        },
      }],
    });
    expect(bundle.success).toBe(true);
    const module = join(directory, "settings.mjs");
    await writeFile(module, await bundle.outputs[0].text());
    const { desktopSettings, setRaceWriter } = await import(pathToFileURL(module).href);
    const home = join(directory, "home");
    const profile = join(directory, "profile");
    await mkdir(profile, { mode: 0o700 });
    const binary = join(directory, "orbital-cli");
    await writeFile(binary, "", { mode: 0o700 });
    await chmod(binary, 0o700);
    await mkdir(join(home, ".cursor"), { recursive: true, mode: 0o700 });
    await mkdir(join(home, ".codex"), { mode: 0o700 });
    const cursor = join(home, ".cursor", "mcp.json");
    const codex = join(home, ".codex", "config.toml");
    const original = '{"mcpServers":{"diffusion":{"url":"http://127.0.0.1:3274/mcp"},"user":{"command":"unrelated"}}}';
    const conflict = '[mcp_servers.diffusion]\ncommand = "different"\n';
    await writeFile(cursor, original, { mode: 0o600 });
    await writeFile(codex, conflict, { mode: 0o600 });
    const apply = () => desktopSettings({ channel: "mcp:migrate-electron", data: ["cursor", "codex"], binary, home, profile });
    expect(await apply()).toMatchObject({ added: ["cursor"], removed: [], failures: [{ id: "codex" }] });
    expect(await readFile(cursor, "utf8")).toBe(original.replace('{"url":"http://127.0.0.1:3274/mcp"}',
      JSON.stringify({ command: binary, args: ["mcp"] })));
    expect(await readFile(codex, "utf8")).toBe(conflict);
    expect(await apply()).toMatchObject({ added: ["cursor"], failures: [{ id: "codex" }] });
    const journal = await readFile(join(profile, ".electron-mcp-cursor.json"), "utf8");
    expect(JSON.parse(journal)).toEqual({ binary, before: '{"url":"http://127.0.0.1:3274/mcp"}' });
    expect(journal).not.toContain("unrelated");

    const migrated = await readFile(cursor, "utf8");
    const edited = migrated.replace("unrelated", "user-edit");
    await writeFile(cursor, edited.replace('"mcp"]', '"mcp","custom"]'));
    const rollback = () => desktopSettings({ channel: "mcp:rollback-electron", data: ["cursor"], binary, home, profile });
    expect(await rollback()).toMatchObject({ removed: [], failures: [{ id: "cursor" }] });
    expect(await readFile(cursor, "utf8")).toContain('"mcp","custom"]');
    await writeFile(cursor, edited);
    expect(await rollback()).toMatchObject({ removed: ["cursor"], failures: [] });
    expect(await readFile(cursor, "utf8")).toBe(original.replace("unrelated", "user-edit"));
    expect(await rollback()).toMatchObject({ removed: ["cursor"], failures: [] });
    expect(await readFile(codex, "utf8")).toBe(conflict);

    const originalToml = 'model = "fixture"\r\n[mcp_servers.diffusion]\r\nurl = "http://127.0.0.1:3274/mcp"\r\n';
    await writeFile(codex, originalToml);
    const codexSettings = (channel: string) => desktopSettings({ channel, data: ["codex"], binary, home, profile });
    expect(await codexSettings("mcp:migrate-electron")).toMatchObject({ added: ["codex"], failures: [] });
    const migratedToml = await readFile(codex, "utf8");
    expect(migratedToml).toContain(`command = "${binary}"`);
    await writeFile(codex, migratedToml.replace('"fixture"', '"user-edit"'));
    expect(await codexSettings("mcp:rollback-electron")).toMatchObject({ removed: ["codex"], failures: [] });
    expect(await readFile(codex, "utf8")).toBe(originalToml.replace('"fixture"', '"user-edit"'));

    const openCodeDir = join(home, ".config", "opencode");
    const openCode = join(openCodeDir, "opencode.json");
    await mkdir(openCodeDir, { recursive: true, mode: 0o700 });
    const flat = '{"mcp":{"diffusion":{"url":"http://127.0.0.1:3274/mcp","type":"remote"},"servers":{"other":{"command":"fixture"}}}}';
    const openCodeSettings = (channel: string) =>
      desktopSettings({ channel, data: ["opencode2"], binary, home, profile });
    const ambiguous = flat.replace('"servers":{', '"servers":{"diffusion":{"url":"http://127.0.0.1:3274/mcp","type":"remote"},');
    await writeFile(openCode, ambiguous);
    expect(await openCodeSettings("mcp:migrate-electron")).toMatchObject({ added: [], failures: [{ id: "opencode2" }] });
    expect(await readFile(openCode, "utf8")).toBe(ambiguous);
    await writeFile(openCode, flat);
    expect(await openCodeSettings("mcp:migrate-electron")).toMatchObject({ added: ["opencode2"], failures: [] });
    const migratedFlat = await readFile(openCode, "utf8");
    expect(migratedFlat).toBe(flat.replace('{"url":"http://127.0.0.1:3274/mcp","type":"remote"}',
      JSON.stringify({ type: "local", command: [binary, "mcp"] })));
    await writeFile(openCode, migratedFlat.replace("fixture", "user-edit"));
    expect(await openCodeSettings("mcp:rollback-electron")).toMatchObject({ removed: ["opencode2"], failures: [] });
    expect(await readFile(openCode, "utf8")).toBe(flat.replace("fixture", "user-edit"));

    const cursorDir = join(home, ".cursor");
    for (const [channel, source, destination] of [
      ["mcp:migrate-electron", original, migrated],
      ["mcp:rollback-electron", migrated, original],
    ]) {
      await writeFile(cursor, source);
      const concurrent = source.replace("unrelated", "synthetic-concurrent-edit");
      setRaceWriter(async (path: string) => {
        expect(path).toBe(cursor);
        if (channel === "mcp:migrate-electron") {
          const saved = join(cursorDir, "agent-save");
          await writeFile(saved, concurrent, { mode: 0o644 });
          await rename(saved, cursor);
        } else {
          await writeFile(cursor, concurrent);
        }
      });
      const result = await desktopSettings({ channel, data: ["cursor"], binary, home, profile });
      setRaceWriter(undefined);
      const saved = await readdir(cursorDir);
      const backups = saved.filter((name) => name.startsWith(".orbital-repair-"));
      expect(backups).toHaveLength(1);
      const [backup] = backups;
      expect(result).toEqual({
        added: [], removed: [], failures: [{ id: "cursor", error: expect.stringContaining(backup) }],
      });
      const privateDir = join(cursorDir, backup);
      expect((await stat(privateDir)).mode & 0o777).toBe(0o700);
      expect(await readFile(join(privateDir, "mcp.json"), "utf8")).toBe(concurrent);
      expect(await readFile(cursor, "utf8")).toBe(destination);
      await rm(privateDir, { recursive: true });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
