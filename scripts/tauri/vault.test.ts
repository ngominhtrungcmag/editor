/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProviderRegistry } from "@diffusionstudio/ai-providers";
import { byokCatalog } from "@diffusionstudio/dapi";
import { BoundFalRecovery } from "../../apps/desktop-tauri/sidecar/byok-recovery";
import { createByok } from "../../apps/desktop-tauri/sidecar/byok";
import { falUrls, falMedia, png, KEY } from "../../apps/desktop/src/ai-providers/fixtures";

test("private policy and restored fal jobs keep their source, ID and destination without another submit", async () => {
  const stage = join(import.meta.dir, "../../apps/desktop-tauri/target/m8-check");
  await mkdir(stage, { recursive: true });
  const directory = await mkdtemp(join(stage, "byok-"));
  try {
    const a = { dir: join(directory, "a"), id: "project-a" };
    const b = { dir: join(directory, "b"), id: "project-b" };
    const requests: string[] = [];
    const routes = new Map<string, () => Response>([
      ["POST", () => Response.json(falUrls)],
      [`GET ${falUrls.status_url}`, () => Response.json({ status: "COMPLETED" })],
      [`GET ${falUrls.response_url}`, () => Response.json({ images: [{ url: falMedia, content_type: "image/png" }] })],
      [`GET ${falMedia}`, () => new Response(png)],
    ]);
    const registry = createProviderRegistry({
      fetch: async (url, init) => {
        const method = init.method ?? "GET";
        requests.push(method);
        if (method === "POST") expect(new Headers(init.headers).get("Authorization")).toBe(`Key ${KEY}`);
        const response = routes.get(method === "POST" ? method : `${method} ${url}`);
        if (!response) throw new Error("Unexpected mock request");
        return response();
      },
    });
    let allowed = false;
    const transfers: unknown[] = [];
    const binding = { generation: "fixture-generation", seal: "fixture-seal" };
    const callHost = async (method: string, value: unknown) => {
      if (method === "byok.binding") {
        expect(value).toEqual({ provider: "fal" });
        return allowed ? binding : null;
      }
      if (method === "byok.cancel-pending") return false;
      if (method === "byok.credential") {
        expect(value).toEqual({ provider: "fal", generation: binding.generation });
        return allowed ? KEY : null;
      }
      expect(method).toBe("byok.renderer");
      const { tool, args } = value as { tool: string; args: unknown };
      transfers.push(args);
      return { ok: true, data: tool === "byok:import-finish" ? [{ filename: "image.png", path: join(a.dir, "out.png"), src: "out.png" }] : null };
    };
    const generate = { directory, agent: true, project: a, channel: "byok:generate", data: {
      provider: "fal", input: { model: byokCatalog.fal.models[0].id, prompt: "mock image", outputFormat: "png" },
      target: { kind: "library", projectDir: a.dir, path: null },
    } };
    const first = createByok(registry);
    expect(await first(generate, callHost)).toEqual({ error: { code: "no-credential" } });
    expect(requests).toEqual([]);
    allowed = true;
    for (const agent of [false, true]) {
      for (const path of [".preview.png", "renders/hero.png", "/tmp/image.png", "../image.png", ""]) {
        expect(await first({ ...generate, agent, data: {
          ...generate.data, target: { ...generate.data.target, path },
        } }, callHost)).toMatchObject({ error: { code: "invalid-input" } });
      }
    }
    expect(requests).toEqual([]);
    const result = await first(generate, callHost);
    const job = result.data as { id: string; projectDir: string };
    expect(job.id).toMatch(/^byok:/);
    expect(job.projectDir).toBe(a.dir);
    const recovery = join(directory, "byok-recovery", "agent");
    const [checkpoint] = await readdir(recovery);
    const path = join(recovery, checkpoint!);
    const contents = await readFile(path, "utf8");
    expect(contents).not.toContain(KEY);
    expect(contents).not.toContain(binding.seal);
    const tampered = JSON.parse(contents);
    tampered.body = tampered.body.replace('"path":null', '"path":"altered.png"');
    await writeFile(path, JSON.stringify(tampered));
    expect(await createByok(registry)({
      directory, project: a, agent: true, channel: "byok:job", data: { id: job.id },
    }, callHost)).toEqual({ error: { code: "not-found" } });
    expect(requests).toEqual(["POST"]);
    await writeFile(path, contents);
    const now = Date.now;
    Date.now = () => now() + 8 * 24 * 60 * 60 * 1000;
    try {
      expect(await createByok(registry)({
        directory, project: a, agent: true, channel: "byok:job", data: { id: job.id },
      }, callHost)).toEqual({ error: { code: "not-found" } });
      expect(requests).toEqual(["POST"]);
    } finally {
      Date.now = now;
      await writeFile(path, contents, { mode: 0o600 });
    }
    // A legitimate older checkpoint keeps its destination and downloaded bytes.
    const store = new BoundFalRecovery(recovery, "local-agent", () => binding);
    const [signed] = await store.load();
    await store.write({ ...signed!, target: { ...signed!.target, path: ".preview.png" } });
    const legacyPoll = { directory, project: a, agent: true, channel: "byok:job", data: { id: job.id } };
    for (let restart = 0; restart < 2; restart++) {
      expect(await createByok(registry)(legacyPoll, callHost)).toMatchObject({
        error: { code: "manual-recovery", message: expect.stringContaining("fal.ai dashboard") },
      });
    }
    const [legacy] = await store.load();
    expect(legacy?.target.path).toBe(".preview.png");
    expect(legacy?.files?.[0]?.bytes.length).toBe(png.length);
    expect(transfers).toHaveLength(0);
    expect(requests.filter((method) => method === "GET")).toHaveLength(3);
    const desktopStore = new BoundFalRecovery(join(directory, "byok-recovery", "desktop"), "desktop", () => binding);
    const list = { ...legacyPoll, agent: false, channel: "byok:jobs", data: null };
    const desktopRecord = { ...legacy!, id: `byok:${crypto.randomUUID()}`, source: "desktop" as const };
    await desktopStore.write({ ...desktopRecord, files: null });
    const queued = await createByok(registry)(list, callHost);
    expect(queued.data).toMatchObject([{ id: desktopRecord.id, status: "queued" }]);
    expect(queued.data).not.toMatchObject([{ error: { code: "manual-recovery" } }]);

    await desktopStore.write(desktopRecord);
    const desktop = createByok(registry);
    const listed = await desktop(list, callHost);
    expect(listed.data).toMatchObject([{
      id: desktopRecord.id, status: "succeeded", pendingProject: a.dir,
      error: { code: "manual-recovery", message: expect.stringContaining("fal.ai dashboard") },
    }]);
    expect(JSON.stringify(listed)).not.toContain(".preview.png");
    for (const project of [b, { ...a, id: "replacement-project" }]) {
      const other = await desktop({ ...list, project }, callHost);
      expect(other.data).toMatchObject([{ id: desktopRecord.id, status: "succeeded" }]);
      expect(other.data).not.toMatchObject([{ error: { code: "manual-recovery" } }]);
    }
    allowed = false;
    expect(await desktop(list, callHost)).toEqual({ data: [] });
    allowed = true;
    expect(transfers).toHaveLength(0);
    expect(requests.filter((method) => method === "GET")).toHaveLength(3);

    await writeFile(path, contents);
    const second = createByok(registry);
    const poll = { directory, project: b, agent: true, channel: "byok:job", data: { id: job.id } };
    expect(await second({ ...poll, agent: false }, callHost)).toEqual({ error: { code: "not-found" } });
    const pending = await second(poll, callHost);
    expect(pending.data).toMatchObject({ id: job.id, projectDir: a.dir, pendingProject: a.dir });
    expect(transfers).toHaveLength(0);
    const imported = await second({ ...poll, project: a }, callHost);
    expect(imported.data).toMatchObject({ id: job.id, projectDir: a.dir, assets: [{ src: "out.png" }] });
    expect(transfers[0]).toMatchObject({ metadata: { projectDir: a.dir, projectId: a.id, jobId: job.id, path: null } });
    const uuid = job.id.slice("byok:".length);
    expect(transfers.at(-1)).toMatchObject({ paid: {
      projectDir: a.dir, projectId: a.id, jobId: uuid,
      files: [{ name: `image-${uuid}.png`, size: png.length, digest: new Bun.CryptoHasher("sha256").update(png).digest("base64") }],
    } });
    expect(requests.filter((method) => method === "POST")).toHaveLength(1);
    expect(JSON.stringify([result, pending, imported, transfers])).not.toContain(KEY);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("fal submission rechecks access after persisting intent", async () => {
  const stage = join(import.meta.dir, "../../apps/desktop-tauri/target/m8-check");
  await mkdir(stage, { recursive: true });
  const directory = await mkdtemp(join(stage, "byok-reauthorize-"));
  try {
    const project = { dir: join(directory, "project"), id: "project" };
    const root = join(directory, "byok-recovery", "agent");
    const byok = createByok(createProviderRegistry({
      fetch: async () => { throw new Error("Provider must not be called"); },
    }));
    let reads = 0;
    const result = await byok({
      directory, project, agent: true, channel: "byok:generate", data: {
        provider: "fal", input: { prompt: "mock image", outputFormat: "png" },
        target: { kind: "library", projectDir: project.dir, path: null },
      },
    }, async (method) => {
      if (method === "byok.binding") return { generation: "fixture-generation", seal: "fixture-seal" };
      if (++reads === 1) return KEY;
      const [checkpoint] = await readdir(root);
      const { body } = JSON.parse(await readFile(join(root, checkpoint!), "utf8"));
      expect(JSON.parse(body).ref).toBeNull();
      return null;
    });
    expect(reads).toBe(2);
    expect(result).toEqual({ error: { code: "no-credential" } });
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("reservation reclaims expired slots in the same session", async () => {
  const stage = join(import.meta.dir, "../../apps/desktop-tauri/target/m8-check");
  await mkdir(stage, { recursive: true });
  const directory = await mkdtemp(join(stage, "byok-slots-"));
  const now = Date.now;
  try {
    const recovery = new BoundFalRecovery(directory, "local-agent", () => ({
      generation: "fixture-generation", seal: "fixture-seal",
    }));
    const reserve = () => recovery.reserve({
      id: "byok:" + crypto.randomUUID(), model: byokCatalog.fal.models[0].id,
      target: { kind: "library", projectDir: directory, projectId: "project", path: null },
      source: "local-agent", createdAt: Date.now(), ref: null, files: null,
    });
    for (let i = 0; i < 8; i++) await reserve();
    await expect(reserve()).rejects.toThrow("recovery store is full");
    Date.now = () => now() + 8 * 24 * 60 * 60 * 1000;
    await reserve();
    expect(await readdir(directory)).toHaveLength(1);
  } finally {
    Date.now = now;
    await rm(directory, { recursive: true, force: true });
  }
});

test("private socket keeps MCP sessions and carries only scoped BYOK requests to the host", async () => {
  const directory = await mkdtemp("/private/tmp/orbital-byok-test-");
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { byokSocketPaths, validateByokSocket } = await import("@diffusionstudio/dapi/byok-socket");
  const { listenByok } = await import("../../apps/desktop-tauri/sidecar/private-byok");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { socketTransport } = await import("../../apps/cli/src/byok-client");
  const token = "f".repeat(64);
  const path = join(directory, "rpc");
  const seen: unknown[] = [];
  const host = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url !== "/agent" || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(403).end();
      return;
    }
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    seen.push(payload);
    const data = payload.channel === "byok:jobs"
      ? [{ id: "byok:00000000-0000-0000-0000-000000000001", status: "queued" }]
      : ["fixture diagnostic"];
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data }));
  });
  let running: Awaited<ReturnType<typeof listenByok>> | undefined;
  const client = new Client({ name: "fixture", version: "1" });
  try {
    const listening = once(host, "listening");
    host.listen(path);
    await listening;
    running = await listenByok({ path, token, version: "1" }, directory);
    const { socket } = byokSocketPaths(directory);
    expect(validateByokSocket(socket).isSocket()).toBe(true);
    await client.connect(socketTransport(socket));
    const result = await client.callTool({ name: "logs", arguments: { byok: true } });
    expect(result.structuredContent).toMatchObject({ entries: [], diagnostics: ["fixture diagnostic", "byok:00000000-0000-0000-0000-000000000001 queued"] });
    expect(seen).toEqual([{ channel: "byok:diagnostics", data: null }, { channel: "byok:jobs", data: null }]);
    const denied = await client.callTool({ name: "generate", arguments: { prompt: "no Cloud fallback" } });
    expect(denied.isError).toBe(true);
    expect(seen).toHaveLength(2);
  } finally {
    await client.close();
    await running?.stop();
    if (host.listening) await new Promise<void>((resolve) => host.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
