/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { ByokError, byokFindModel } from "@diffusionstudio/dapi";
import { imageOutput, MAX_MEDIA_BYTES, mp4Output, validateFalJob } from "@diffusionstudio/ai-providers";
import { isTempPath, writeFileAtomic } from "../atomic";

import type { ProviderJobRef } from "@diffusionstudio/ai-providers";
import type { ByokJobView, ByokProvider, ByokTarget } from "@diffusionstudio/dapi";
import type { ByokFile, ByokSource } from "./gateway";

export type FalRef = Extract<ProviderJobRef, { provider: "fal" }>;
export type RecoveryRecord = {
  id: string;
  /** Older Electron records are always fal. */
  provider?: ByokProvider;
  terminal?: Pick<ByokJobView, "status" | "assets" | "error">;
  model: string;
  target: Extract<ByokTarget, { kind: "library" }> & { projectId: string };
  source: ByokSource;
  createdAt: number;
  ref: ProviderJobRef | null;
  files: ByokFile[] | null;
};

const TTL = 7 * 24 * 60 * 60 * 1000;
const MAX_JOBS = 8;
const MAX_RECORD_BYTES = Math.ceil(MAX_MEDIA_BYTES / 3) * 4 + 16 * 1024;
const ID = /^byok:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const EXT = { jpeg: "jpg", png: "png", webp: "webp", mp4: "mp4" } as const;

function validTarget({ projectDir, projectId, path }: RecoveryRecord["target"]): boolean {
  return typeof projectDir === "string" && isAbsolute(projectDir) && !projectDir.includes("\0") &&
    typeof projectId === "string" && !!projectId && (path === null ||
      (typeof path === "string" && !/[\\\0]/.test(path) && path.split("/").every((part) => part && part !== "." && part !== "..")));
}

function parse(id: string, raw: string): RecoveryRecord | null {
  const data = JSON.parse(raw);
  if (data?.version !== 1 || data.id !== id || !byokFindModel("fal", data.model) ||
      !Number.isSafeInteger(data.createdAt) || data.createdAt > Date.now() ||
      (data.source !== "desktop" && data.source !== "local-agent")) return null;
  const { projectDir, projectId, path } = data.target ?? {};
  const target = { kind: "library", projectDir, projectId, path } as const;
  if (!validTarget(target)) return null;

  let ref: FalRef | null = null;
  let files: ByokFile[] | null = null;
  if (data.ref !== null) {
    ref = validateFalJob({ provider: "fal", model: data.model, id: data.ref?.id, queue: data.ref?.queue });
    const { numImages, outputFormat } = ref.queue;

    if (data.files !== null) {
      if (!Array.isArray(data.files) || data.files.length !== numImages) return null;
      files = [];
      let total = 0;
      for (const encoded of data.files) {
        if (typeof encoded !== "string") return null;
        const bytes = Buffer.from(encoded, "base64");
        total += bytes.length;
        if (total > MAX_MEDIA_BYTES) return null;
        files.push({ filename: `${outputFormat === "mp4" ? "video" : "image"}.${EXT[outputFormat]}`, ...(outputFormat === "mp4" ? mp4Output(bytes) : imageOutput(bytes, outputFormat)) });
      }
    }
  }
  return { id, model: data.model, target, source: data.source, createdAt: data.createdAt, ref, files };
}

export class FalRecovery {
  private readonly slots = new Set<string>();

  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  expired(record: RecoveryRecord): boolean {
    return Date.now() - record.createdAt >= TTL;
  }

  async load(): Promise<RecoveryRecord[]> {
    await this.ensureDirectory();
    const records: RecoveryRecord[] = [];
    for (const name of await readdir(this.directory)) {
      const file = join(this.directory, name);
      if (isTempPath(name)) {
        await unlink(file).catch(() => undefined);
        continue;
      }
      const id = "byok:" + name.slice(0, -5);
      if (!name.endsWith(".json") || !ID.test(id)) continue;
      this.slots.add(id);
      if (records.length >= MAX_JOBS) {
        await this.remove(id).catch(() => undefined);
        continue;
      }
      let record: RecoveryRecord | null = null;
      try {
        const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const info = await handle.stat();
          if (info.isFile() && info.size <= MAX_RECORD_BYTES && (process.getuid === undefined ||
              (info.uid === process.getuid() && (info.mode & 0o077) === 0))) {
            record = parse(id, await handle.readFile("utf8"));
          }
        } finally {
          await handle.close();
        }
      } catch {
        // A malformed entry cannot supply a provider reference or an import target.
      }
      if (record && !this.expired(record)) records.push(record);
      else await this.remove(id).catch(() => undefined);
    }
    return records.sort((a, b) => a.createdAt - b.createdAt);
  }

  async reserve(record: RecoveryRecord): Promise<void> {
    if (!validTarget(record.target)) throw new ByokError("invalid-input", "invalid-input", "Invalid project destination for fal.ai recovery.");
    if (this.slots.size >= MAX_JOBS) {
      throw new ByokError("invalid-input", "invalid-input", "The fal.ai recovery store is full. Reopen projects with pending results before starting another job.");
    }
    this.slots.add(record.id);
    try {
      await this.write(record);
    } catch {
      this.slots.delete(record.id);
      throw new ByokError("invalid-input", "invalid-input", "Could not prepare fal.ai restart recovery on this device.");
    }
  }

  async write({ id, model, target: { projectDir, projectId, path }, source, createdAt, ref, files }: RecoveryRecord): Promise<void> {
    await this.ensureDirectory();
    if (ref && ref.provider !== "fal") throw new Error("Invalid fal.ai recovery reference.");
    // Select provider fields explicitly. A completed adapter result also carries outputs.
    const upstream = ref && {
      id: ref.id,
      queue: {
        statusUrl: ref.queue.statusUrl,
        responseUrl: ref.queue.responseUrl,
        cancelUrl: ref.queue.cancelUrl,
        numImages: ref.queue.numImages,
        outputFormat: ref.queue.outputFormat,
      },
    };
    const encoded = files?.map(({ bytes }) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")) ?? null;
    const text = JSON.stringify({ version: 1, id, model, target: { projectDir, projectId, path }, source, createdAt, ref: upstream, files: encoded });
    if (Buffer.byteLength(text) > MAX_RECORD_BYTES) throw new Error("fal.ai recovery record exceeds its size limit");
    await writeFileAtomic(this.path(id), text, 0o600);
  }

  async remove(id: string): Promise<void> {
    await unlink(this.path(id)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    this.slots.delete(id);
  }

  private async ensureDirectory(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.directory);
    if (!info.isDirectory() || (process.getuid !== undefined &&
        (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) {
      throw new Error("fal.ai recovery requires a private directory");
    }
  }

  private path(id: string): string {
    if (!ID.test(id)) throw new Error("Invalid fal.ai recovery job ID");
    return join(this.directory, id.slice("byok:".length) + ".json");
  }
}
