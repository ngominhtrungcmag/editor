/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, statfs, unlink, writeFile, open } from "node:fs/promises";
import { join } from "node:path";
import { trustedSender } from "./credentials/ipc";
import { MAIN_CHANNELS } from "./main-channels";

import type { WebContents } from "electron";
import type { LocalAsrModelState, LocalAsrModelsState } from "./main-channels";
import type { mainBridge } from "./main-manager";

const REVISION = "5359861c739e955e79d9a303bcbc70fb988958b1";
const BASE_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/${REVISION}`;

export const LOCAL_ASR_MODEL_CATALOG = [
  ["tiny", "Tiny", "ggml-tiny.bin", 77691713, "be07e048e1e599ad463c8d2a135645097a538221678b7acdd1b1919c6e1b21", "Fastest, least accurate."],
  ["base", "Base", "ggml-base.bin", 147951465, "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe", "Fast, for clear speech."],
  ["small", "Small", "ggml-small.bin", 487601967, "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b", "Better with accents and noise."],
  ["large-v3-turbo-q5", "Large v3 Turbo (compact)", "ggml-large-v3-turbo-q5_0.bin", 574041195, "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2", "Close to the best accuracy in a smaller file. Recommended."],
  ["large-v3-turbo", "Large v3 Turbo", "ggml-large-v3-turbo.bin", 1624555275, "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69", "Close to the best accuracy, faster than Large v3."],
  ["large-v3", "Large v3", "ggml-large-v3.bin", 3095033483, "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2", "Most accurate, slowest."],
] as const;

type CatalogEntry = typeof LOCAL_ASR_MODEL_CATALOG[number];
export type LocalAsrModelId = CatalogEntry[0];
export type LocalAsrModelManagerDeps = {
  root: string;
  helperReady: boolean;
  override: string | null;
  baseUrl?: string;
  fetch?: typeof fetch;
  catalog?: readonly CatalogEntry[];
  isModelInUse?(path: string): boolean;
  emit?(state: LocalAsrModelsState): void;
};

function entryFor(catalog: readonly CatalogEntry[], id: unknown): CatalogEntry | undefined {
  return catalog.find((entry) => entry[0] === id);
}

function modelPath(root: string, entry: CatalogEntry): string {
  return join(root, entry[2]);
}

function stateModel(entry: CatalogEntry, status: LocalAsrModelState["status"], selected: boolean, received = 0, error?: string): LocalAsrModelState {
  return { id: entry[0], label: entry[1], description: entry[5], bytes: entry[3], status, received, selected, ...(error ? { error } : {}) };
}

export class LocalAsrModelManager {
  private readonly deps: Required<Pick<LocalAsrModelManagerDeps, "baseUrl" | "fetch" | "catalog">> & LocalAsrModelManagerDeps;
  private selected: LocalAsrModelId | null = null;
  private readonly downloads = new Map<LocalAsrModelId, Promise<void>>();
  private readonly controllers = new Map<LocalAsrModelId, AbortController>();
  private readonly statuses = new Map<LocalAsrModelId, { status: LocalAsrModelState["status"]; received: number; error?: string }>();
  private lastEmit = 0;
  private pendingEmit: ReturnType<typeof setTimeout> | undefined;

  constructor(deps: LocalAsrModelManagerDeps) {
    this.deps = { ...deps, baseUrl: deps.baseUrl ?? BASE_URL, fetch: deps.fetch ?? fetch, catalog: deps.catalog ?? LOCAL_ASR_MODEL_CATALOG };
    void this.initialize();
  }

  private async initialize(): Promise<void> {
    await mkdir(this.deps.root, { recursive: true });
    for (const name of await readdir(this.deps.root).catch(() => [])) {
      if (name.endsWith(".part")) await unlink(join(this.deps.root, name)).catch(() => {});
    }
    try {
      const saved = JSON.parse(await readFile(join(this.deps.root, "selected.json"), "utf8")) as { id?: unknown };
      if (entryFor(this.deps.catalog, saved.id) && await this.isInstalled(saved.id as LocalAsrModelId)) this.selected = saved.id as LocalAsrModelId;
    } catch { /* no selection is valid */ }
    this.selected ??= (await Promise.all(this.deps.catalog.map(async (entry) => (await this.isInstalled(entry[0])) ? entry[0] : null))).find(Boolean) ?? null;
    await this.persistSelection();
    void this.emit();
  }

  private async isInstalled(id: LocalAsrModelId): Promise<boolean> {
    const entry = entryFor(this.deps.catalog, id);
    if (!entry) return false;
    try { return (await stat(modelPath(this.deps.root, entry))).size === entry[3]; } catch { return false; }
  }

  private async persistSelection(): Promise<void> {
    if (this.selected) await writeFile(join(this.deps.root, "selected.json"), JSON.stringify({ id: this.selected }));
    else await rm(join(this.deps.root, "selected.json"), { force: true });
  }

  private async emit(): Promise<void> {
    if (!this.deps.emit) return;
    const now = Date.now();
    if (now - this.lastEmit < 240) {
      if (!this.pendingEmit) this.pendingEmit = setTimeout(() => { this.pendingEmit = undefined; void this.emit(); }, 240 - (now - this.lastEmit));
      return;
    }
    this.lastEmit = now;
    this.deps.emit(await this.state());
  }

  async state(): Promise<LocalAsrModelsState> {
    const models = await Promise.all(this.deps.catalog.map(async (entry) => {
      const current = this.statuses.get(entry[0]);
      const installed = await this.isInstalled(entry[0]);
      return stateModel(entry, installed ? "installed" : current?.status ?? "available", this.selected === entry[0], current?.received ?? (installed ? entry[3] : 0), current?.error);
    }));
    return { helperReady: this.deps.helperReady, override: this.deps.override, models };
  }

  selectedPath(): string | null {
    const entry = entryFor(this.deps.catalog, this.selected);
    return entry && existsSync(modelPath(this.deps.root, entry)) ? modelPath(this.deps.root, entry) : null;
  }

  async install(id: unknown): Promise<void> {
    const entry = entryFor(this.deps.catalog, id);
    if (!entry) throw new Error("Unknown local ASR model.");
    if (!this.deps.helperReady) throw new Error("This build does not include the Whisper engine.");
    const existing = this.downloads.get(entry[0]);
    if (existing) return existing.then(() => undefined);
    if (await this.isInstalled(entry[0])) { if (!this.selected) await this.select(entry[0]); return; }
    const promise = this.download(entry).finally(() => this.downloads.delete(entry[0]));
    this.downloads.set(entry[0], promise);
    await Promise.resolve();
  }

  cancel(id: unknown): void {
    const entry = entryFor(this.deps.catalog, id);
    if (!entry) return;
    this.statuses.get(entry[0]);
    this.controllers.get(entry[0])?.abort();
  }

  cancelAll(): void {
    for (const controller of this.controllers.values()) controller.abort();
  }

  async select(id: unknown): Promise<void> {
    const entry = entryFor(this.deps.catalog, id);
    if (!entry || !(await this.isInstalled(entry[0]))) throw new Error("The local ASR model is not installed.");
    this.selected = entry[0];
    await this.persistSelection();
    void this.emit();
  }

  async remove(id: unknown): Promise<void> {
    const entry = entryFor(this.deps.catalog, id);
    if (!entry) throw new Error("Unknown local ASR model.");
    const path = modelPath(this.deps.root, entry);
    if (this.deps.isModelInUse?.(path)) throw new Error("This model is transcribing now. Try again when it finishes.");
    await rm(path, { force: true });
    if (this.selected === entry[0]) {
      this.selected = null;
      for (const candidate of this.deps.catalog) if (await this.isInstalled(candidate[0])) { this.selected = candidate[0]; break; }
      await this.persistSelection();
    }
    this.emit();
  }

  private async download(entry: CatalogEntry): Promise<void> {
    const path = modelPath(this.deps.root, entry);
    const part = `${path}.part`;
    const controller = new AbortController();
    this.controllers.set(entry[0], controller);
    this.statuses.set(entry[0], { status: "downloading", received: 0 }); void this.emit();
    try {
      const filesystem = await statfs(this.deps.root);
      const available = filesystem.bavail * filesystem.bsize;
      if (available < entry[3]) throw new Error(`Not enough disk space. Need ${formatBytes(entry[3])}.`);
      const response = await this.deps.fetch(`${this.deps.baseUrl}/${entry[2]}`, { signal: controller.signal, redirect: "follow" });
      if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}).`);
      const handle = await open(part, "w");
      const hash = createHash("sha256"); let received = 0;
      try {
        const reader = response.body.getReader();
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          if (!chunk.value) continue;
          received += chunk.value.byteLength; hash.update(chunk.value); await handle.write(chunk.value);
          this.statuses.set(entry[0], { status: "downloading", received }); void this.emit();
        }
      } finally { await handle.close(); }
      this.statuses.set(entry[0], { status: "verifying", received }); void this.emit();
      if (received !== entry[3]) throw new Error(`Downloaded file is ${formatBytes(received)}, expected ${formatBytes(entry[3])}.`);
      if (hash.digest("hex") !== entry[4]) throw new Error("Downloaded file failed its checksum.");
      await rename(part, path);
      if (!this.selected) { this.selected = entry[0]; await this.persistSelection(); }
      this.statuses.delete(entry[0]); void this.emit();
    } catch (error) {
      await rm(part, { force: true });
      this.statuses.set(entry[0], { status: "available", received: 0, error: controller.signal.aborted ? "Download cancelled." : error instanceof Error ? error.message : String(error) });
      void this.emit();
    } finally { this.controllers.delete(entry[0]); }
  }
}

export function formatBytes(bytes: number): string {
  return bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(1)} GB` : `${Math.round(bytes / 1_000_000)} MB`;
}

export function registerLocalAsrModelIpc(
  bridge: Pick<typeof mainBridge, "handle">,
  manager: LocalAsrModelManager,
  getContents: (event: Parameters<typeof trustedSender>[0]) => WebContents | undefined,
  appUrl: string,
): void {
  const authorize = (event: Parameters<typeof trustedSender>[0]) => { if (!trustedSender(event, getContents(event), appUrl)) throw new Error("Untrusted local ASR model request"); };
  bridge.handle(MAIN_CHANNELS.LOCAL_ASR_MODELS, async (request, event) => { authorize(event); if (request !== undefined) throw new Error("Invalid local ASR models request"); return manager.state(); });
  bridge.handle(MAIN_CHANNELS.LOCAL_ASR_MODEL_INSTALL, async (request, event) => { authorize(event); await manager.install(request); });
  bridge.handle(MAIN_CHANNELS.LOCAL_ASR_MODEL_CANCEL, (request, event) => { authorize(event); manager.cancel(request); });
  bridge.handle(MAIN_CHANNELS.LOCAL_ASR_MODEL_SELECT, async (request, event) => { authorize(event); await manager.select(request); });
  bridge.handle(MAIN_CHANNELS.LOCAL_ASR_MODEL_REMOVE, async (request, event) => { authorize(event); await manager.remove((request as { id?: unknown })?.id); });
}
