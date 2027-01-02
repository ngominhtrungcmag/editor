/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_ASR_MODEL_CATALOG, LocalAsrModelManager, registerLocalAsrModelIpc } from "./local-asr-models";
import { LocalSpeechService } from "./local-asr";
import { MAIN_CHANNELS } from "./main-channels";

import type { IpcMainEvent } from "electron";
import type { RequestListener } from "node:http";

const TINY = Buffer.from("tiny model fixture");
const BASE = Buffer.from("base model fixture");
const hash = (body: Buffer) => createHash("sha256").update(body).digest("hex");
const catalog = [
  ["tiny", "Tiny", "ggml-tiny.bin", TINY.length, hash(TINY), "Fastest, least accurate."],
  ["base", "Base", "ggml-base.bin", BASE.length, hash(BASE), "Fast, for clear speech."],
] as const;

let root: string;
const cleanup: (() => Promise<unknown>)[] = [];
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "orbital-asr-models-test-")); });
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  await rm(root, { recursive: true, force: true });
});

function manager(options: Partial<ConstructorParameters<typeof LocalAsrModelManager>[0]> = {}) {
  const models = new LocalAsrModelManager({ root, helperReady: true, override: null, catalog, ...options });
  cleanup.push(() => models.stop());
  return models;
}

async function server(serve: RequestListener): Promise<string> {
  const http = createServer(serve);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>((resolve) => {
    http.close(() => resolve());
    http.closeAllConnections();
  }));
  return `http://127.0.0.1:${(http.address() as { port: number }).port}`;
}

async function waitForModel(models: LocalAsrModelManager, fields: object) {
  await vi.waitFor(async () => expect((await models.state()).models[0]).toMatchObject(fields));
}

describe("Whisper model manager", () => {
  it("uses the pinned catalog hashes", () => {
    const hashes = LOCAL_ASR_MODEL_CATALOG.map((entry) => entry[4]);
    expect(hashes).toEqual([
      "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21",
      "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
      "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
      "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
      "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69",
      "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2",
      "57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe",
      "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
    ]);
    for (const digest of hashes) expect(digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("downloads each model from its engine's repository", async () => {
    const urls: string[] = [];
    const models = manager({
      catalog: [["base", "Base", "ggml-base.bin", 4, hash(BASE), ""], ["vi", "Vi", "vi.tzf.gz", 4, hash(BASE), ""]],
      fetch: async (url) => { urls.push(String(url)); return new Response(null, { status: 404 }); },
    });
    await models.install("base");
    await models.install("vi");
    await vi.waitFor(() => expect(urls).toHaveLength(2));
    expect(urls).toEqual(expect.arrayContaining([
      expect.stringMatching(/ggerganov\/whisper\.cpp\/.*\/ggml-base\.bin$/),
      expect.stringMatching(/TelegramMessenger\/TinyASR\/.*\/models\/vi\.tzf\.gz$/),
    ]));
  });

  it("follows a redirect and streams a verified model from a local HTTP server", async () => {
    const baseUrl = await server((request, response) => {
      if (request.url === "/ggml-tiny.bin") response.writeHead(302, { location: "/model" }).end();
      else response.end(TINY);
    });
    const models = manager({ baseUrl, fetch });
    expect((await models.install("tiny")).models[0]).toMatchObject({ status: "downloading", received: 0 });
    await waitForModel(models, { status: "installed", selected: true, received: TINY.length });
    expect(await readFile(join(root, "ggml-tiny.bin"))).toEqual(TINY);
    expect(JSON.parse(await readFile(join(root, "selected.json"), "utf8"))).toEqual({ id: "tiny" });
    expect(await readdir(root)).not.toContain("ggml-tiny.bin.part");
  });

  it.each([
    ["wrong hash", Buffer.alloc(TINY.length), /checksum/],
    ["short body", TINY.subarray(0, 1), /expected/],
    ["oversized body", Buffer.concat([TINY, TINY]), /larger than expected/],
  ])("rejects a %s without keeping any partial file or replacing an installed model", async (_name, body, error) => {
    await writeFile(join(root, "ggml-base.bin"), BASE);
    const models = manager({ fetch: vi.fn(async () => new Response(body)) });
    await models.install("tiny");
    await waitForModel(models, { status: "available", received: 0, error });
    expect(await readdir(root)).toEqual(["ggml-base.bin"]);
    expect(await readFile(join(root, "ggml-base.bin"))).toEqual(BASE);
  });

  it("rejects an HTTPS redirect to HTTP before making the redirected request", async () => {
    const get = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://example.test/model" } }));
    const models = manager({ fetch: get });
    await models.install("tiny");
    await waitForModel(models, { status: "available", error: /HTTPS/ });
    expect(get).toHaveBeenCalledOnce();
  });

  it("cancels a streaming download and leaves a plain Install state", async () => {
    const baseUrl = await server((_request, response) => { response.write(TINY.subarray(0, 3)); });
    const models = manager({ baseUrl });
    await models.install("tiny");
    await waitForModel(models, { status: "downloading", received: 3 });
    const canceled = (await models.cancel("tiny")).models[0];
    expect(canceled).toMatchObject({ status: "available", received: 0 });
    expect(canceled).not.toHaveProperty("error");
    expect(await readdir(root)).toEqual([]);
  });

  it("aborts all buffered writes and removes partial downloads before stopping", async () => {
    const baseUrl = await server((_request, response) => { response.write(TINY.subarray(0, 3)); });
    const models = manager({ baseUrl });
    await models.install("tiny");
    await waitForModel(models, { received: 3 });
    await models.stop();
    expect(await readdir(root)).toEqual([]);
  });

  it("checks disk space before contacting the server and reports the required size", async () => {
    const get = vi.fn<typeof fetch>();
    const models = manager({ statfs: async () => ({ bavail: 0, bsize: 4096 }), fetch: get });
    await models.install("tiny");
    await waitForModel(models, { status: "available", error: `Not enough disk space. Need ${TINY.length} bytes.` });
    expect(get).not.toHaveBeenCalled();
  });

  it("acknowledges two concurrent installs before the shared download finishes", async () => {
    const response = Promise.withResolvers<Response>();
    const get = vi.fn(() => response.promise);
    const models = manager({ fetch: get });
    try {
      const replies = await Promise.all([models.install("tiny"), models.install("tiny")]);
      expect(replies.map(({ models }) => models[0]?.status)).toEqual(["downloading", "downloading"]);
      await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
    } finally {
      response.resolve(new Response(TINY));
    }
    await waitForModel(models, { status: "installed" });
  });

  it("selects, persists and falls back after removing the selected model", async () => {
    await writeFile(join(root, "ggml-tiny.bin"), TINY);
    await writeFile(join(root, "ggml-base.bin"), BASE);
    const models = manager();
    expect((await models.select("base")).models[1]).toMatchObject({ selected: true });
    expect(await manager().selectedPath()).toBe(join(root, "ggml-base.bin"));
    expect((await models.remove("base")).models[0]).toMatchObject({ selected: true });
    expect(await models.selectedPath()).toBe(join(root, "ggml-tiny.bin"));
    expect((await models.remove("tiny")).models.every(({ selected }) => !selected)).toBe(true);
    expect(await models.selectedPath()).toBeNull();
  });

  it("finds a hand-copied Base model by size and ignores an invalid choice on the first transcription", async () => {
    const base = join(root, "ggml-base.bin");
    await writeFile(base, "");
    await truncate(base, LOCAL_ASR_MODEL_CATALOG[1][3]);
    await writeFile(join(root, "selected.json"), JSON.stringify({ id: "tiny" }));
    const models = manager({ catalog: LOCAL_ASR_MODEL_CATALOG });
    const local = new LocalSpeechService({ helper: base, model: () => models.selectedPath() });
    expect(await local.status()).toMatchObject({ available: true, model: base });
    expect((await models.state()).models[1]).toMatchObject({ status: "installed", selected: true });
  });

  it("requires the override file and its own engine even if another engine is ready", async () => {
    const override = join(root, "custom.tzf.gz");
    const models = manager({ override });
    await writeFile(override, "custom");
    expect(await models.state()).toMatchObject({ helperReady: true, overrideReady: false });
    expect(await manager({ override: join(root, "missing.bin") }).state()).toMatchObject({ overrideReady: false });
  });

  it("prefers the override, suppresses selected badges, and rejects changing the model", async () => {
    const override = join(root, "custom.bin");
    await writeFile(override, "custom");
    await writeFile(join(root, "ggml-base.bin"), BASE);
    const models = manager({ override });
    expect(await models.selectedPath()).toBe(override);
    expect(await models.state()).toMatchObject({ override, overrideReady: true, models: [{ selected: false }, { selected: false }] });
    await expect(models.select("base")).rejects.toThrow("ORBITAL_ASR_MODEL");
  });

  it("cleans up a stale .part before accepting an immediate install", async () => {
    await writeFile(join(root, "ggml-tiny.bin.part"), "stale");
    const models = manager({ fetch: vi.fn(async () => new Response(TINY)) });
    await models.install("tiny");
    await waitForModel(models, { status: "installed" });
    expect(await readdir(root)).not.toContain("ggml-tiny.bin.part");
  });

  it("allows retrying initialization after a filesystem error", async () => {
    const blocked = join(root, "models");
    await writeFile(blocked, "not a directory");
    const models = manager({ root: blocked });
    await expect(models.state()).rejects.toThrow();
    await rm(blocked);
    await expect(models.state()).resolves.toMatchObject({ helperReady: true });
  });

  it("will not remove a model while another model is selected and the old model is still running", async () => {
    await writeFile(join(root, "ggml-tiny.bin"), TINY);
    await writeFile(join(root, "ggml-base.bin"), BASE);
    const models = manager({ isModelInUse: (path): boolean => local.isModelInUse(path) });
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const local = new LocalSpeechService({
      helper: join(root, "ggml-base.bin"), model: () => models.selectedPath(), tmp: root,
      run: async (_file, args) => {
        started.resolve();
        await finish.promise;
        await writeFile(`${args[args.indexOf("-of") + 1]}.json`, JSON.stringify({ segments: [] }));
        return { stdout: "" };
      },
    });
    const running = local.transcribe({ bytes: TINY, mediaType: "audio/wav" });
    await started.promise;
    try {
      await models.select("base");
      await expect(models.remove("tiny")).rejects.toThrow("transcribing now");
    } finally {
      finish.resolve();
      await running;
    }
    expect((await models.remove("tiny")).models[0]).toMatchObject({ status: "available" });
  });
});

describe("Whisper model IPC", () => {
  const channels = [MAIN_CHANNELS.LOCAL_ASR_MODEL_INSTALL, MAIN_CHANNELS.LOCAL_ASR_MODEL_CANCEL,
    MAIN_CHANNELS.LOCAL_ASR_MODEL_SELECT, MAIN_CHANNELS.LOCAL_ASR_MODEL_REMOVE];

  function ipc(models: LocalAsrModelManager) {
    const url = "file:///Orbital.app/web/index.html";
    const mainFrame = { url: `${url}#/settings` };
    const windows = [{ webContents: { mainFrame } }, { webContents: { mainFrame: { url } } }];
    const contents = windows[0]!.webContents;
    const handlers = new Map<string, (value: unknown, event: IpcMainEvent) => unknown>();
    const emit = vi.fn();
    registerLocalAsrModelIpc({ handle: (channel, handler) => { handlers.set(channel, handler as never); }, emit },
      models, () => contents as never, url, () => windows as never);
    return { windows, emit, call: async (channel: string, value: unknown, frame: unknown = mainFrame) =>
      handlers.get(channel)!(value, { sender: contents, senderFrame: frame } as IpcMainEvent) };
  }

  it("refuses an untrusted frame, payloads other than {id}, and unknown ids", async () => {
    const { call, emit } = ipc(manager());
    await expect(call(MAIN_CHANNELS.LOCAL_ASR_MODELS, undefined, { url: "https://example.test" })).rejects.toThrow("Untrusted");
    await expect(call(MAIN_CHANNELS.LOCAL_ASR_MODELS, {})).rejects.toThrow("Invalid");
    for (const channel of channels) {
      await expect(call(channel, { id: "tiny" }, { url: "https://example.test" })).rejects.toThrow("Untrusted");
      for (const invalid of ["tiny", null, { id: 2 }, { id: "tiny", url: "https://example.test" }]) {
        await expect(call(channel, invalid)).rejects.toThrow("Invalid");
      }
      await expect(call(channel, { id: "unknown" })).rejects.toThrow("Unknown");
    }
    expect(emit).not.toHaveBeenCalled();
  });

  it("returns state for every operation and broadcasts changes to every window", async () => {
    const response = Promise.withResolvers<Response>();
    const models = manager({ fetch: (_url, options) => {
      options?.signal?.addEventListener("abort", () => response.reject(options.signal?.reason), { once: true });
      return response.promise;
    } });
    const { call, emit, windows } = ipc(models);
    expect(await call(MAIN_CHANNELS.LOCAL_ASR_MODELS, undefined)).toMatchObject({ helperReady: true });
    const started = await call(MAIN_CHANNELS.LOCAL_ASR_MODEL_INSTALL, { id: "tiny" });
    expect(started).toMatchObject({ models: [{ status: "downloading" }, { status: "available" }] });
    for (const window of windows) expect(emit).toHaveBeenCalledWith(window, MAIN_CHANNELS.LOCAL_ASR_MODELS_CHANGED, started);
    expect(await call(MAIN_CHANNELS.LOCAL_ASR_MODEL_CANCEL, { id: "tiny" })).toMatchObject({ models: [{ status: "available" }, { status: "available" }] });
    await writeFile(join(root, "ggml-base.bin"), BASE);
    expect(await call(MAIN_CHANNELS.LOCAL_ASR_MODEL_SELECT, { id: "base" })).toMatchObject({ models: [{ selected: false }, { selected: true }] });
    expect(await call(MAIN_CHANNELS.LOCAL_ASR_MODEL_REMOVE, { id: "base" })).toMatchObject({ models: [{ status: "available" }, { status: "available" }] });
  });
});
