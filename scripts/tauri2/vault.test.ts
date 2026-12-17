/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProviderRegistry } from "@diffusionstudio/ai-providers";
import { byokCatalog } from "@diffusionstudio/dapi";
import { BoundProviderRecovery } from "../../apps/desktop-tauri2/sidecar/byok-recovery";
import { createByok } from "../../apps/desktop-tauri2/sidecar/byok";
import { falUrls, falMedia, png, KEY } from "../../apps/desktop/src/ai-providers/fixtures";

test("private policy and restored fal jobs keep their source, ID and destination without another submit", async () => {
  const stage = join(import.meta.dir, "../../apps/desktop-tauri2/target/sidecars");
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
        if ((value as { provider: string }).provider !== "fal") return null;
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
    const store = new BoundProviderRecovery(recovery, "local-agent", () => binding);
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
    const desktopStore = new BoundProviderRecovery(join(directory, "byok-recovery", "desktop"), "desktop", () => binding);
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
    expect(await second(poll, callHost)).toEqual({ error: { code: "not-found" } });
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
    expect(JSON.stringify([result, imported, transfers])).not.toContain(KEY);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("fal submission rechecks access after persisting intent", async () => {
  const stage = join(import.meta.dir, "../../apps/desktop-tauri2/target/sidecars");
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
  const stage = join(import.meta.dir, "../../apps/desktop-tauri2/target/sidecars");
  await mkdir(stage, { recursive: true });
  const directory = await mkdtemp(join(stage, "byok-slots-"));
  const now = Date.now;
  try {
    const recovery = new BoundProviderRecovery(directory, "local-agent", () => ({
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

test("Runway resumes polls and cancels after restart while OpenAI imports a cached unary response", async () => {
  const directory = await mkdtemp("/private/tmp/orbital-paid-providers-");
  try {
    const project = { dir: join(directory, "project"), id: "project" };
    const task = "00000000-0000-4000-8000-000000000001";
    const endpoint = "https://api.dev.runwayml.com/v1";
    const requests: string[] = [];
    const registry = createProviderRegistry({
      fetch: async (url, init) => {
        requests.push(`${init.method ?? "GET"} ${url}`);
        if (url === `${endpoint}/image_to_video`) {
          expect(JSON.parse(String(init.body)).promptImage[0].uri).toBe(`data:image/png;base64,${Buffer.from(png).toString("base64")}`);
          return Response.json({ id: task });
        }
        if (url === `${endpoint}/tasks/${task}`) {
          return init.method === "DELETE" ? new Response(null) : Response.json({ id: task, status: "RUNNING" });
        }
        if (url === "https://api.openai.com/v1/images/generations") {
          return Response.json({ data: [{ b64_json: Buffer.from(png).toString("base64") }] });
        }
        throw new Error("Unexpected mock request.");
      },
    });
    const binding = { generation: "mock-account", seal: "mock-seal" };
    let allowImport = false;
    const callHost = async (method: string, value: unknown) => {
      if (method === "byok.binding") return ["runway", "openai"].includes((value as { provider: string }).provider) ? binding : null;
      if (method === "byok.credential") return KEY;
      if (method === "byok.input-chunk") {
        expect(value).toEqual({ index: 0, offset: 0 });
        return Buffer.from(png).toString("base64");
      }
      if (method === "byok.cancel-pending") return false;
      expect(method).toBe("byok.renderer");
      if (!allowImport) return { ok: false, error: { code: "no-project" } };
      const { tool } = value as { tool: string };
      return { ok: true, data: tool === "byok:import-finish" ? [{ filename: "image.png", path: join(project.dir, "image.png"), src: "image.png" }] : null };
    };
    const target = { kind: "library", projectDir: project.dir, path: null };
    const submit = (provider: string, input: object, agent = false) =>
      createByok(registry)({ directory, project, agent, channel: "byok:generate", data: { provider, input, target } }, callHost);
    const poll = (id: string) =>
      createByok(registry)({ directory, project, channel: "byok:job", data: { id } }, callHost);
    const runway = await submit("runway", { prompt: "Mock video", images: [{ size: png.length, mediaType: "image/png" }] }, true);
    expect(runway.data).toMatchObject({ provider: "runway", status: "queued" });
    const runwayId = (runway.data as { id: string }).id;
    const pollRunway = (active: typeof project | null, cancel = false) =>
      createByok(registry)({ directory, project: active, agent: true, channel: "byok:job", data: { id: runwayId, cancel } }, callHost);
    for (const active of [null, { ...project, dir: join(directory, "other") }, { ...project, id: "replacement" }]) {
      expect(await pollRunway(active)).toEqual({ error: { code: "not-found" } });
      expect(await pollRunway(active, true)).toEqual({ error: { code: "not-found" } });
    }
    expect(requests).toEqual([`POST ${endpoint}/image_to_video`]);
    expect((await pollRunway(project)).data).toMatchObject({ status: "running" });
    expect((await pollRunway(project, true)).data).toMatchObject({ status: "canceled" });
    const agentHistory = await createByok(registry)({ directory, project, agent: true, channel: "byok:jobs", data: null }, callHost);
    expect(agentHistory.data).toMatchObject([{ id: runwayId, status: "canceled" }]);

    const openai = await submit("openai", { model: byokCatalog.openai.models[1].id, prompt: "Mock image" });
    expect(openai.data).toMatchObject({ provider: "openai", pendingProject: project.dir });
    allowImport = true;
    expect((await poll((openai.data as { id: string }).id)).data).toMatchObject({ status: "succeeded", assets: [{ src: "image.png" }] });

    const history = await createByok(registry)({ directory, project, channel: "byok:jobs", data: null }, callHost);
    expect(history.data).toEqual([expect.objectContaining({ provider: "openai", status: "succeeded" })]);
    expect(requests).toEqual([
      `POST ${endpoint}/image_to_video`, `GET ${endpoint}/tasks/${task}`, `DELETE ${endpoint}/tasks/${task}`,
      "POST https://api.openai.com/v1/images/generations",
    ]);
    expect(JSON.stringify([runway, openai, history])).not.toContain(KEY);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Quit waits for an accepted Runway reference to become durable and restart can poll it", async () => {
  const directory = await mkdtemp("/private/tmp/orbital-paid-checkpoint-");
  try {
    const project = { dir: join(directory, "project"), id: "project" };
    const task = "00000000-0000-4000-8000-000000000001";
    const root = join(directory, "byok-recovery", "desktop", "runway");
    let checkpoint = "";
    const requests: string[] = [];
    const registry = createProviderRegistry({
      fetch: async (url, init) => {
        requests.push(init.method ?? "GET");
        if (init.method === "POST") {
          const [file] = await readdir(root);
          checkpoint = join(root, file);
          await rename(checkpoint, checkpoint + ".intent");
          await mkdir(checkpoint);
          return Response.json({ id: task });
        }
        expect(url.endsWith("/tasks/" + task)).toBe(true);
        return Response.json({ id: task, status: "RUNNING" });
      },
    });
    const host = async (method: string, args: unknown) => {
      if (method === "byok.binding") {
        return (args as { provider: string }).provider === "runway" ? { generation: "fixture", seal: "fixture" } : null;
      }
      if (method === "byok.credential") return KEY;
      if (method === "byok.input-chunk") return Buffer.from(png).toString("base64");
      if (method === "byok.cancel-pending") return false;
      throw new Error("Unexpected host call");
    };
    const sidecar = createByok(registry);
    const submitted = await sidecar({
      directory, project, channel: "byok:generate",
      data: { provider: "runway", input: { prompt: "Fixture", images: [{ size: png.length, mediaType: "image/png" }] },
        target: { kind: "library", projectDir: project.dir, path: null } },
    }, host);
    expect(submitted.data).toMatchObject({ status: "queued", note: expect.stringContaining("Could not save") });
    const id = (submitted.data as { id: string }).id;
    const flush = { directory, project: null, channel: "byok:flush-checkpoints", data: null };
    const poll = { directory, project, channel: "byok:job", data: { id } };
    expect(await sidecar(flush, host)).toMatchObject({ error: { code: "checkpoint-pending" } });
    expect(await sidecar(poll, host)).toMatchObject({ error: { code: "checkpoint-pending" } });
    expect(requests).toEqual(["POST"]);

    await rmdir(checkpoint);
    await rename(checkpoint + ".intent", checkpoint);
    expect(await sidecar(flush, host)).toEqual({ data: true });
    expect((await createByok(registry)(poll, host)).data).toMatchObject({ id, status: "running" });
    expect(requests).toEqual(["POST", "GET"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Move sees paid work until import settles and Locate recovers a relink after restart", async () => {
  const directory = await mkdtemp("/private/tmp/orbital-paid-locate-");
  try {
    const original = { dir: join(directory, "Original"), id: "old-path-id" };
    const relocated = { dir: join(directory, "Relocated"), id: "new-path-id", folderIdentity: "real-folder" };
    const provider = Promise.withResolvers<Response>();
    const submitted = Promise.withResolvers<void>();
    let posts = 0;
    const registry = createProviderRegistry({
      fetch: async (_url, init) => {
        expect(init.method).toBe("POST");
        posts++;
        submitted.resolve();
        return (await provider.promise).clone();
      },
    });
    const binding = { generation: "fixture-generation", seal: "fixture-seal" };
    const published = new Set<string>();
    let publicationAttempts = 0;
    let interrupted = true;
    let importingRestoredSource = false;
    const host = async (method: string, args: unknown) => {
      if (method === "byok.binding") return (args as { provider: string }).provider === "openai" ? binding : null;
      if (method === "byok.credential") return KEY;
      if (method === "byok.cancel-pending") return false;
      const call = args as { tool: string; args: { metadata?: object; paid?: { projectDir: string; projectId: string; jobId: string } } };
      expect(method).toBe("byok.renderer");
      if (call.tool === "byok:import-start" && !published.size && interrupted) {
        if ((call.args.metadata as { projectDir: string }).projectDir === original.dir) {
          return { ok: false, error: { code: "no-project" } };
        }
      }
      if (call.tool !== "byok:import-finish") return { ok: true };
      const destination = importingRestoredSource ? original : relocated;
      expect(call.args.paid).toMatchObject({ projectDir: destination.dir, projectId: destination.id });
      publicationAttempts++;
      published.add(call.args.paid!.jobId);
      if (interrupted) {
        interrupted = false;
        return { ok: false, error: { code: "no-project" } };
      }
      return { ok: true, data: [{ filename: "image.png", path: join(destination.dir, "image.png"), src: "image.png" }] };
    };
    const first = createByok(registry);
    const pending = (project: typeof original) => ({ directory, project, channel: "byok:relocation-check", data: null });
    const generate = {
      directory, project: original, channel: "byok:generate",
      data: { provider: "openai", input: { model: byokCatalog.openai.models[1].id, prompt: "Fixture" },
        target: { kind: "library", projectDir: original.dir, path: null } },
    };
    const submission = first(generate, host);
    await submitted.promise;
    expect(await first(pending(original), host)).toEqual({ error: { code: "byok-host-busy" } });
    expect((await createByok(registry)(pending(original), host)).data).toMatchObject([expect.stringMatching(/^byok:/)]);
    provider.resolve(Response.json({ data: [{ b64_json: Buffer.from(png).toString("base64") }] }));
    const job = (await submission).data as { id: string };
    expect(await first(pending(original), host)).toEqual({ data: [job.id] });
    expect(await first(pending({ ...original, id: "other" }), host)).toEqual({ data: [] });

    // The host commits Locate before the first poll running in the new document.
    await writeFile(join(directory, "byok-relocations.json"), JSON.stringify([{
      fromDir: original.dir, fromId: original.id, toDir: relocated.dir, toId: relocated.id,
      folderIdentity: relocated.folderIdentity, jobIds: [job.id],
    }]), { mode: 0o600 });
    const poll = (project: typeof original) => ({ directory, project, channel: "byok:job", data: { id: job.id } });
    expect(await first(pending(relocated), host)).toEqual({ data: [job.id] });
    for (const wrong of [original, { ...relocated, id: "wrong-id" }, { ...relocated, folderIdentity: "replacement" }]) {
      expect(await first(poll(wrong), host)).toEqual({ error: { code: "not-found" } });
    }
    expect(publicationAttempts).toBe(0);
    expect((await first(poll(relocated), host)).data).toMatchObject({ pendingProject: relocated.dir });
    expect((await createByok(registry)(poll(relocated), host)).data).toMatchObject({ assets: [{ src: "image.png" }] });
    expect(await createByok(registry)(pending(relocated), host)).toEqual({ data: [] });
    expect((await createByok(registry)(poll(relocated), host)).data).toMatchObject({ assets: [{ src: "image.png" }] });
    expect(publicationAttempts).toBe(2);
    expect(published.size).toBe(1);
    expect(posts).toBe(1);

    // A backup with the old project ID can start new work at the old path.
    const offlineHost = (method: string, args: unknown) => method === "byok.renderer"
      ? Promise.resolve({ ok: false, error: { code: "no-project" } }) : host(method, args);
    const restored = (await createByok(registry)(generate, offlineHost)).data as { id: string };
    expect(restored.id).not.toBe(job.id);
    const restoredPoll = { ...poll(original), data: { id: restored.id } };
    const restarted = createByok(registry);
    expect(await restarted({ ...restoredPoll, project: relocated }, host)).toMatchObject({ data: { pendingProject: original.dir } });
    expect(await restarted(pending(original), host)).toEqual({ data: [restored.id] });
    expect(await restarted(pending(relocated), host)).toEqual({ data: [] });
    importingRestoredSource = true;
    expect((await restarted(restoredPoll, host)).data).toMatchObject({ assets: [{ src: "image.png" }] });
    expect(published.size).toBe(2);
    expect(posts).toBe(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("private socket keeps MCP sessions and carries only scoped BYOK requests to the host", async () => {
  const directory = await mkdtemp("/private/tmp/orbital-byok-test-");
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { byokSocketPaths, validateByokSocket } = await import("@diffusionstudio/dapi/byok-socket");
  const { listenByok } = await import("../../apps/desktop-tauri2/sidecar/private-byok");
  const { BYOK_PROFILE_DIRECTORY } = await import("../../apps/desktop-tauri2/sidecar/byok-path");
  const v2Root = join(directory, BYOK_PROFILE_DIRECTORY);
  const previousRoot = join(directory, "orbital2");
  const v3Root = join(directory, "orbital");
  const modulePath = JSON.stringify(join(import.meta.dir, "../../apps/desktop-tauri2/sidecar/byok-path.ts"));
  const profile = Bun.spawnSync([process.execPath, "--eval",
    `globalThis.ORBITAL_TAURI2_SMOKE = true; console.log((await import(${modulePath})).BYOK_PROFILE_DIRECTORY)`,
  ], { env: {} });
  expect(profile.exitCode).toBe(0);
  expect(BYOK_PROFILE_DIRECTORY).toBe("orb-editor");
  expect(profile.stdout.toString().trim()).toBe("orb-editor-test");
  const smokeRoot = join(directory, profile.stdout.toString().trim());
  for (const root of [v2Root, previousRoot, v3Root, smokeRoot]) await mkdir(root, { mode: 0o700 });

  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { socketTransport } = await import("../../apps/cli/src/byok-client");
  const token = "f".repeat(64);
  const previousToken = "e".repeat(64);
  const v3Token = "c".repeat(64);
  const smokeToken = "d".repeat(64);
  const path = join(directory, "rpc");
  const seen: unknown[] = [];
  const host = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const bearer = req.headers.authorization;
    const identity = new Map([
      [`Bearer ${token}`, "v2"], [`Bearer ${previousToken}`, "previous"], [`Bearer ${v3Token}`, "v3"], [`Bearer ${smokeToken}`, "smoke"],
    ]).get(bearer ?? "");
    if (req.url !== "/agent" || !identity) {
      res.writeHead(403).end();
      return;
    }
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    seen.push({ ...payload, identity });
    const data = payload.channel === "byok:jobs"
      ? [{ id: "byok:00000000-0000-0000-0000-000000000001", status: "queued" }]
      : ["fixture diagnostic"];
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data }));
  });
  let running: Awaited<ReturnType<typeof listenByok>> | undefined;
  let previous: Awaited<ReturnType<typeof listenByok>> | undefined;
  let v3: Awaited<ReturnType<typeof listenByok>> | undefined;
  let runningSmoke: Awaited<ReturnType<typeof listenByok>> | undefined;
  const smokeClient = new Client({ name: "fixture-smoke", version: "1" });
  const client = new Client({ name: "fixture-v2", version: "1" });
  const previousClient = new Client({ name: "fixture-previous", version: "1" });
  const v3Client = new Client({ name: "fixture-v3", version: "1" });
  try {
    const listening = once(host, "listening");
    host.listen(path);
    await listening;
    running = await listenByok({ path, token, version: "1" }, v2Root);
    previous = await listenByok({ path, token: previousToken, version: "1" }, previousRoot);
    v3 = await listenByok({ path, token: v3Token, version: "1" }, v3Root);
    runningSmoke = await listenByok({ path, token: smokeToken, version: "1" }, smokeRoot);
    const smokeSocket = byokSocketPaths(smokeRoot).socket;
    expect(validateByokSocket(smokeSocket).isSocket()).toBe(true);
    await smokeClient.connect(socketTransport(smokeSocket));
    const { socket } = byokSocketPaths(v2Root);
    const previousSocket = byokSocketPaths(previousRoot).socket;
    expect(socket).not.toBe(previousSocket);
    expect(validateByokSocket(previousSocket).isSocket()).toBe(true);
    await previousClient.connect(socketTransport(previousSocket));
    const v3Socket = byokSocketPaths(v3Root).socket;
    expect(socket).not.toBe(v3Socket);
    expect(validateByokSocket(v3Socket).isSocket()).toBe(true);
    await v3Client.connect(socketTransport(v3Socket));
    expect(validateByokSocket(socket).isSocket()).toBe(true);
    await client.connect(socketTransport(socket));
    const result = await client.callTool({ name: "logs", arguments: { byok: true } });
    expect(result.structuredContent).toMatchObject({ entries: [], diagnostics: ["fixture diagnostic", "byok:00000000-0000-0000-0000-000000000001 queued"] });
    await previousClient.callTool({ name: "logs", arguments: { byok: true } });
    await v3Client.callTool({ name: "logs", arguments: { byok: true } });
    await smokeClient.callTool({ name: "logs", arguments: { byok: true } });
    expect(seen).toEqual([
      { channel: "byok:diagnostics", data: null, identity: "v2" },
      { channel: "byok:jobs", data: null, identity: "v2" },
      { channel: "byok:diagnostics", data: null, identity: "previous" },
      { channel: "byok:jobs", data: null, identity: "previous" },
      { channel: "byok:diagnostics", data: null, identity: "v3" },
      { channel: "byok:jobs", data: null, identity: "v3" },
      { channel: "byok:diagnostics", data: null, identity: "smoke" },
      { channel: "byok:jobs", data: null, identity: "smoke" },
    ]);
    const denied = await client.callTool({ name: "generate", arguments: { prompt: "no Cloud fallback" } });
    expect(denied.isError).toBe(true);
    expect(seen).toHaveLength(8);
  } finally {
    await client.close();
    await previousClient.close();
    await v3Client.close();
    await smokeClient.close();
    await runningSmoke?.stop();
    await running?.stop();
    await previous?.stop();
    await v3?.stop();
    if (host.listening) await new Promise<void>((resolve) => host.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
