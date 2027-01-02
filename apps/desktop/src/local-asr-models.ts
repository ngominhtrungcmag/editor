/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash } from "node:crypto";
import { statSync, unlinkSync } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, statfs } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { writeFileAtomic } from "./atomic";
import { trustedSender } from "./credentials/ipc";
import { isTinyAsrModel } from "./local-asr";
import { MAIN_CHANNELS } from "./main-channels";

import type { BrowserWindow, WebContents } from "electron";
import type { LocalAsrModelState, LocalAsrModelsState } from "./main-channels";
import type { mainBridge } from "./main-manager";

const REVISION = "5359861c739e955e79d9a303bcbc70fb988958b1";
const BASE_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/${REVISION}`;

const TINYASR_BASE_URL = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models";

export const LOCAL_ASR_MODEL_CATALOG = [
  ["tiny", "Tiny", "ggml-tiny.bin", 77691713, "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21", "Fastest, least accurate."],
  ["base", "Base", "ggml-base.bin", 147951465, "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe", "Fast, for clear speech."],
  ["small", "Small", "ggml-small.bin", 487601967, "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b", "Better with accents and noise."],
  ["large-v3-turbo-q5", "Large v3 Turbo (compact)", "ggml-large-v3-turbo-q5_0.bin", 574041195, "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2", "Close to the best accuracy in a smaller file."],
  ["large-v3-turbo", "Large v3 Turbo", "ggml-large-v3-turbo.bin", 1624555275, "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69", "Close to the best accuracy, faster than Large v3."],
  ["large-v3", "Large v3", "ggml-large-v3.bin", 3095033483, "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2", "Most accurate, slowest."],
  ["tinyasr-vi", "TinyASR Vietnamese", "vi.tzf.gz", 36794068, "57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe", "Small and fast. Vietnamese speech only."],
  ["tinyasr-en", "TinyASR English", "en-ru-uk.tzf.gz", 33400935, "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53", "Small and fast. English speech only."],
] as const;

type CatalogEntry = readonly [id: string, label: string, file: string, bytes: number, sha256: string, description: string];
type Download = {
  controller: AbortController;
  status: "downloading" | "verifying";
  received: number;
  done: Promise<void>;
};

export type LocalAsrModelManagerDeps = {
  root: string;
  helperReady: boolean;
  override: string | null;
  baseUrl?: string;
  fetch?: typeof fetch;
  catalog?: readonly CatalogEntry[];
  statfs?(path: string): Promise<{ bavail: number; bsize: number }>;
  isModelInUse?(path: string): boolean;
};

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

export class LocalAsrModelManager {
  private readonly deps: LocalAsrModelManagerDeps;
  private readonly catalog: readonly CatalogEntry[];
  private readonly selectionPath: string;
  private selected: CatalogEntry | undefined;
  private readonly downloads = new Map<string, Download>();
  private readonly errors = new Map<string, string>();
  private ready: Promise<void> | undefined;
  private mutations = Promise.resolve();
  private changed: ((state: LocalAsrModelsState) => void) | undefined;
  private stopping = false;
  private lastEmit = 0;
  private pendingEmit: ReturnType<typeof setTimeout> | undefined;

  constructor(deps: LocalAsrModelManagerDeps) {
    this.deps = deps;
    this.catalog = deps.catalog ?? LOCAL_ASR_MODEL_CATALOG;
    this.selectionPath = join(deps.root, "selected.json");
  }

  prepare(): Promise<void> {
    // All callers join initialization; a failed read can be retried from Settings.
    return this.ready ??= this.initialize().catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
  }

  private async initialize(): Promise<void> {
    await mkdir(this.deps.root, { recursive: true });
    const files = await readdir(this.deps.root, { withFileTypes: true });
    for (const file of files) {
      if (file.name.endsWith(".part") && !file.isDirectory()) {
        await rm(join(this.deps.root, file.name), { force: true });
      }
    }
    try {
      const saved = JSON.parse(await readFile(this.selectionPath, "utf8")) as { id?: unknown } | null;
      this.selected = this.catalog.find(([id]) => id === saved?.id);
    } catch (error) {
      if (!(error instanceof SyntaxError) && !missing(error)) throw error;
    }
  }

  private entry(id: string): CatalogEntry {
    const entry = this.catalog.find(([candidate]) => candidate === id);
    if (!entry) throw new Error("Unknown local ASR model.");
    return entry;
  }

  private modelPath(entry: CatalogEntry): string {
    return join(this.deps.root, entry[2]);
  }

  private installed(entry: CatalogEntry): boolean {
    const file = statSync(this.modelPath(entry), { throwIfNoEntry: false });
    return file?.isFile() === true && file.size === entry[3];
  }

  private current(): CatalogEntry | undefined {
    if (this.selected && this.installed(this.selected)) return this.selected;
    return this.catalog.find((entry) => this.installed(entry));
  }

  async selectedPath(): Promise<string | null> {
    if (this.deps.override) return this.deps.override;
    await this.prepare();
    const entry = this.current();
    return entry ? this.modelPath(entry) : null;
  }

  private async persistSelection(entry: CatalogEntry | undefined): Promise<void> {
    await writeFileAtomic(this.selectionPath, JSON.stringify({ id: entry?.[0] ?? null }));
    this.selected = entry;
  }

  private mutate(change: () => Promise<void>): Promise<void> {
    const result = this.mutations.then(change);
    this.mutations = result.catch(() => {});
    return result;
  }

  async state(): Promise<LocalAsrModelsState> {
    await this.prepare();
    return this.snapshot();
  }

  private snapshot(): LocalAsrModelsState {
    const selected = this.deps.override ? undefined : this.current();
    const models = this.catalog.map((entry): LocalAsrModelState => {
      const [id, label, , bytes, , description] = entry;
      const download = this.downloads.get(id);
      const installed = this.installed(entry);
      const error = this.errors.get(id);
      return {
        id, label, description, bytes,
        status: installed ? "installed" : download?.status ?? "available",
        received: installed ? bytes : download?.received ?? 0,
        selected: entry === selected,
        ...(error ? { error } : {}),
      };
    });
    const { helperReady, override } = this.deps;
    const overrideReady = !!override && helperReady
      && this.catalog.some(([, , file]) => isTinyAsrModel(file) === isTinyAsrModel(override))
      && statSync(override, { throwIfNoEntry: false })?.isFile() === true;
    return { helperReady, override, overrideReady, models };
  }

  onChange(listener: (state: LocalAsrModelsState) => void): void {
    this.changed = listener;
  }

  private emit(progress = false): void {
    if (!this.changed || this.stopping) return;
    const delay = 250 - (Date.now() - this.lastEmit);
    if (progress && delay > 0) {
      this.pendingEmit ??= setTimeout(() => this.emit(), delay);
      return;
    }
    clearTimeout(this.pendingEmit);
    this.pendingEmit = undefined;
    this.lastEmit = Date.now();
    try {
      this.changed(this.snapshot());
    } catch (error) {
      console.error("[local speech] Could not publish model state", error);
    }
  }

  async install(id: string): Promise<LocalAsrModelsState> {
    const entry = this.entry(id);
    await this.prepare();
    if (!this.deps.helperReady) throw new Error("This build does not include a speech engine.");
    if (this.stopping) throw new Error("The app is quitting.");
    if (!this.downloads.has(id) && !this.installed(entry)) {
      const download: Download = {
        controller: new AbortController(), status: "downloading", received: 0,
        done: Promise.resolve().then(() => this.download(entry, download)),
      };
      this.downloads.set(id, download);
      this.errors.delete(id);
      this.emit();
    }
    return this.snapshot();
  }

  async cancel(id: string): Promise<LocalAsrModelsState> {
    this.entry(id);
    await this.prepare();
    const download = this.downloads.get(id);
    if (download) {
      download.controller.abort();
      await download.done;
    }
    return this.snapshot();
  }

  get downloading(): boolean {
    return this.downloads.size > 0;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.pendingEmit);
    const downloads = [...this.downloads.values()];
    for (const download of downloads) download.controller.abort();
    await Promise.all(downloads.map(({ done }) => done));
  }

  async select(id: string): Promise<LocalAsrModelsState> {
    const entry = this.entry(id);
    await this.prepare();
    if (this.deps.override) throw new Error("The model is set by ORBITAL_ASR_MODEL.");
    await this.mutate(async () => {
      if (!this.installed(entry)) throw new Error("The local ASR model is not installed.");
      await this.persistSelection(entry);
    });
    this.emit();
    return this.snapshot();
  }

  async remove(id: string): Promise<LocalAsrModelsState> {
    const entry = this.entry(id);
    await this.prepare();
    await this.mutate(async () => {
      if (!this.installed(entry)) throw new Error("The local ASR model is not installed.");
      const path = this.modelPath(entry);
      if (this.deps.isModelInUse?.(path)) throw new Error("This model is transcribing now. Try again when it finishes.");
      const selected = this.current() === entry;
      // No await between the in-use check and removing the file.
      unlinkSync(path);
      if (selected) await this.persistSelection(this.current());
    });
    this.emit();
    return this.snapshot();
  }

  private async fetchModel(file: string, signal: AbortSignal): Promise<Response> {
    let url = new URL(`${this.deps.baseUrl ?? (isTinyAsrModel(file) ? TINYASR_BASE_URL : BASE_URL)}/${file}`);
    for (let redirects = 0; redirects <= 10; redirects++) {
      const testLoopback = this.deps.baseUrl && url.protocol === "http:" && url.hostname === "127.0.0.1";
      if ((!testLoopback && url.protocol !== "https:") || url.username || url.password) {
        throw new Error("Model downloads require HTTPS.");
      }
      const response = await (this.deps.fetch ?? fetch)(url, { signal, redirect: "manual" });
      const location = response.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) return response;
      await response.body?.cancel();
      url = new URL(location, url);
    }
    throw new Error("Too many redirects while downloading the model.");
  }

  private async download(entry: CatalogEntry, download: Download): Promise<void> {
    const [id, , file, bytes, sha256] = entry;
    const path = this.modelPath(entry);
    const part = `${path}.part`;
    const { signal } = download.controller;
    try {
      const { bavail, bsize } = await (this.deps.statfs ?? statfs)(this.deps.root);
      if (bavail * bsize < bytes) throw new Error(`Not enough disk space. Need ${formatBytes(bytes)}.`);
      signal.throwIfAborted();
      const response = await this.fetchModel(file, signal);
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`Download failed (${response.status}).`);
      }
      const hash = createHash("sha256");
      const emitProgress = () => this.emit(true);
      // Open before reading so even an immediate stream failure can close it before cleanup.
      const handle = await open(part, "wx");
      try {
        await pipeline(response.body, async function* (source: AsyncIterable<Uint8Array>) {
          for await (const chunk of source) {
            if (download.received + chunk.byteLength > bytes) {
              throw new Error(`Downloaded file is larger than expected (${bytes} bytes).`);
            }
            hash.update(chunk);
            download.received += chunk.byteLength;
            yield chunk;
            emitProgress();
          }
        }, handle.createWriteStream(), { signal });
      } finally {
        await handle.close();
      }
      download.status = "verifying";
      this.emit();
      if (download.received !== bytes) throw new Error(`Downloaded ${download.received} bytes; expected ${bytes}.`);
      if (hash.digest("hex") !== sha256) throw new Error("Downloaded file failed its checksum.");
      await this.mutate(async () => {
        signal.throwIfAborted();
        // A file copied in while the download ran already counts as installed.
        if (this.installed(entry)) return;
        const first = !this.current();
        await rename(part, path);
        if (first) await this.persistSelection(entry);
      });
    } catch (error) {
      if (!signal.aborted) this.errors.set(id, error instanceof Error ? error.message : String(error));
      download.controller.abort();
    } finally {
      await rm(part, { force: true }).catch((error: Error) => this.errors.set(id, error.message));
      this.downloads.delete(id);
      this.emit();
    }
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1_000_000) return `${bytes} bytes`;
  return bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(1)} GB` : `${Math.round(bytes / 1_000_000)} MB`;
}

export function registerLocalAsrModelIpc(
  bridge: Pick<typeof mainBridge, "handle" | "emit">,
  manager: LocalAsrModelManager,
  getContents: (event: Parameters<typeof trustedSender>[0]) => WebContents | undefined,
  appUrl: string,
  getWindows: () => BrowserWindow[],
): void {
  const authorize = (event: Parameters<typeof trustedSender>[0]) => {
    if (!trustedSender(event, getContents(event), appUrl)) throw new Error("Untrusted local ASR model request");
  };
  bridge.handle(MAIN_CHANNELS.LOCAL_ASR_MODELS, (request, event) => {
    authorize(event);
    if (request !== undefined) throw new Error("Invalid local ASR models request");
    return manager.state();
  });
  for (const [channel, action] of [
    [MAIN_CHANNELS.LOCAL_ASR_MODEL_INSTALL, (id: string) => manager.install(id)],
    [MAIN_CHANNELS.LOCAL_ASR_MODEL_CANCEL, (id: string) => manager.cancel(id)],
    [MAIN_CHANNELS.LOCAL_ASR_MODEL_SELECT, (id: string) => manager.select(id)],
    [MAIN_CHANNELS.LOCAL_ASR_MODEL_REMOVE, (id: string) => manager.remove(id)],
  ] as const) {
    bridge.handle(channel, (request, event) => {
      authorize(event);
      if (!request || typeof request !== "object" || Array.isArray(request) ||
          Object.keys(request).length !== 1 || typeof request.id !== "string" || !request.id) {
        throw new Error("Invalid local ASR model request");
      }
      return action(request.id);
    });
  }
  manager.onChange((state) => {
    for (const window of getWindows()) bridge.emit(window, MAIN_CHANNELS.LOCAL_ASR_MODELS_CHANGED, state);
  });
}
