/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHmac, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { imageOutput, MAX_MEDIA_BYTES, mp3Output, mp4Output, validateFalJob, wavOutput } from "@diffusionstudio/ai-providers";
import { ByokError, byokFindModel } from "@diffusionstudio/dapi";
import { FalRecovery, type RecoveryRecord } from "../../../packages/desktop-host/src/ai-providers/fal-recovery";
import type { ByokJobView, ByokProvider } from "@diffusionstudio/dapi";
import type { ProviderJobRef } from "@diffusionstudio/ai-providers";
import { tempPathFor } from "../../../packages/desktop-host/src/atomic";

export type PaidProvider = Exclude<ByokProvider, "apple">;
export type Binding = { generation: string; seal: string };
const ID = /^byok:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const LIMIT = Math.ceil(MAX_MEDIA_BYTES / 3) * 4 + 32 * 1024;

type Target = RecoveryRecord["target"];

export type PaidRelocation = {
  fromDir: string; fromId: string; toDir: string; toId: string; folderIdentity: string; jobIds?: string[];
};

export async function readPaidRelocations(directory: string): Promise<PaidRelocation[]> {
  let handle;
  try {
    handle = await open(join(directory, "byok-relocations.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024 ||
        (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) throw new Error("Invalid paid relocation journal.");
    const contents = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(contents, 0, contents.length, 0);
    if (bytesRead !== stat.size) throw new Error("Paid relocation journal changed.");
    const entries = JSON.parse(contents.toString("utf8", 0, bytesRead));
    if (!Array.isArray(entries) || entries.some((entry: PaidRelocation) =>
      !entry || typeof entry.fromDir !== "string" || !isAbsolute(entry.fromDir) ||
      typeof entry.toDir !== "string" || !isAbsolute(entry.toDir) || entry.fromDir === entry.toDir ||
      typeof entry.fromId !== "string" || !entry.fromId || typeof entry.toId !== "string" || !entry.toId ||
      typeof entry.folderIdentity !== "string" || !entry.folderIdentity ||
      (entry.jobIds !== undefined && (!Array.isArray(entry.jobIds) ||
        entry.jobIds.some((id) => typeof id !== "string" || !ID.test(id)))))) throw new Error("Invalid paid relocation journal.");
    return entries;
  } finally {
    await handle.close();
  }
}

// The Keychain binding authorizes and authenticates the entire checkpoint,
// including the original destination, source and provider reference.
export class BoundProviderRecovery extends FalRecovery {
  private readonly admitted = new Map<string, RecoveryRecord>();
  private readonly originals = new Map<string, Target>();

  constructor(
    private readonly root: string, private readonly source: RecoveryRecord["source"],
    private readonly binding: () => Binding | undefined, private readonly provider: PaidProvider = "fal",
    private readonly relocations: readonly PaidRelocation[] = [],
  ) {
    super(root);
  }

  supports(provider: ByokProvider): boolean {
    return provider === this.provider;
  }

  async complete(record: RecoveryRecord, job: ByokJobView): Promise<void> {
    const { status, assets, error } = job;
    await this.write({ ...record, ref: null, files: null, terminal: { status, assets, error } });
  }

  hasReference(id: string): boolean {
    const record = this.admitted.get(id);
    return !!record?.ref && !this.expired(record);
  }

  belongsToProject(id: string, project: { dir: string; id: string }): boolean {
    const record = this.admitted.get(id);
    return !!record && !this.expired(record) &&
      record.target.projectDir === project.dir && record.target.projectId === project.id;
  }

  hasNamedDestination(id: string, project: { dir: string; id: string }): boolean {
    const record = this.admitted.get(id);
    return !!record && record.target.path !== null && this.belongsToProject(id, project);
  }

  pendingIds(project: { dir: string; id: string }): string[] {
    return [...this.admitted.values()]
      .filter((record) => !record.terminal && this.belongsToProject(record.id, project))
      .map(({ id }) => id);
  }

  canImport(id: string, project: { dir: string; id: string; folderIdentity?: string | null } | null): boolean {
    const target = this.originals.get(id);
    if (!target) return true;
    const { folderIdentity } = this.relocate(id, target);
    return project !== null && folderIdentity === project.folderIdentity && this.belongsToProject(id, project);
  }

  private relocate(id: string, original: Target): { target: Target; folderIdentity?: string } {
    let target = original;
    let folderIdentity: string | undefined;
    if (target.path === null) {
      for (const entry of this.relocations) {
        if (entry.jobIds?.includes(id) && target.projectDir === entry.fromDir && target.projectId === entry.fromId) {
          target = { ...target, projectDir: entry.toDir, projectId: entry.toId };
          folderIdentity = entry.folderIdentity;
        }
      }
    }
    return { target, folderIdentity };
  }

  override async load(strict = false): Promise<RecoveryRecord[]> {
    await this.ensurePrivate();
    const binding = this.binding();
    if (!binding) return [];
    const records: RecoveryRecord[] = [];
    for (const name of await readdir(this.root)) {
      const id = "byok:" + name.slice(0, -5);
      if (!name.endsWith(".json") || !ID.test(id)) continue;
      try {
        const handle = await open(join(this.root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        let envelope;
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > LIMIT || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) continue;
          const buffer = Buffer.alloc(stat.size + 1);
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
          if (bytesRead !== stat.size) continue;
          envelope = JSON.parse(buffer.toString("utf8", 0, bytesRead));
        } finally {
          await handle.close();
        }
        const { body, mac } = envelope;
        if (typeof body !== "string" || typeof mac !== "string" || !/^[0-9a-f]{64}$/.test(mac) ||
            !timingSafeEqual(Buffer.from(mac, "hex"), this.mac(binding, body))) continue;
        const data = JSON.parse(body);
        const model = byokFindModel(this.provider, data.model);
        if (data.generation !== binding.generation || data.provider !== this.provider || data.id !== id ||
            !model || !Number.isSafeInteger(data.createdAt) || data.createdAt > Date.now() || data.source !== this.source ||
            data.target?.kind !== "library" || !isAbsolute(data.target.projectDir) || typeof data.target.projectId !== "string") continue;
        const ref: ProviderJobRef | null = data.ref === null ? null : this.provider === "fal"
          ? validateFalJob(data.ref) : data.ref;
        if (ref && (ref.provider !== this.provider || ref.model !== data.model ||
            typeof ref.id !== "string" || !ref.id || ref.id.length > 256)) continue;
        if (ref?.provider === "runway" && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(ref.id)) continue;
        let files: RecoveryRecord["files"] = null;
        if (data.files !== null) {
          if (!ref || !Array.isArray(data.files) ||
              data.files.length !== (ref.provider === "fal" ? ref.queue.numImages : 1)) continue;
          const output = ref.provider !== "fal" ? model.output[0] : ref.queue.outputFormat === "mp4"
            ? "video/mp4" : `image/${ref.queue.outputFormat}`;
          files = data.files.map(({ filename, bytes }: { filename: string; bytes: string }) => {
            if (!/^[a-z][a-z0-9-]*\.[a-z0-9]+$/.test(filename) || typeof bytes !== "string") throw new Error("Invalid saved media.");
            const decoded = Buffer.from(bytes, "base64");
            const media = output === "audio/wav" ? wavOutput(bytes) : output === "audio/mpeg" ? mp3Output(decoded)
              : output === "video/mp4" ? mp4Output(decoded) : imageOutput(decoded, output.slice(6) as "png" | "jpeg" | "webp");
            return { filename, ...media };
          });
        }
        const terminal = data.terminal;
        if (terminal && (ref || files || !["succeeded", "failed", "canceled"].includes(terminal.status) ||
            !Array.isArray(terminal.assets))) continue;
        const { target } = this.relocate(id, data.target);
        const record: RecoveryRecord = {
          id, provider: this.provider, ref, files, target, source: data.source, model: data.model,
          createdAt: data.createdAt, terminal,
        };
        if (this.expired(record)) {
          await this.remove(id);
          continue;
        }
        if (target !== data.target) this.originals.set(id, data.target);
        this.admitted.set(id, { ...record, files: null });
        records.push(record);
      } catch (error) {
        if (strict) throw error;
        // An unreadable or unauthenticated checkpoint never authorizes polling.
      }
    }
    return records.sort((left, right) => left.createdAt - right.createdAt);
  }

  override async reserve(record: RecoveryRecord): Promise<void> {
    for (const [id, checkpoint] of this.admitted) {
      if (this.expired(checkpoint)) await this.remove(id);
    }
    const terminal = [...this.admitted.values()].filter((job) => job.terminal).sort((a, b) => a.createdAt - b.createdAt);
    for (const job of terminal.slice(0, Math.max(0, terminal.length - 15))) await this.remove(job.id);
    if (this.admitted.size - terminal.slice(-15).length >= 8) {
      throw new ByokError("invalid-input", "invalid-input", "The paid job recovery store is full.");
    }
    await this.write(record);
  }

  override async write(record: RecoveryRecord): Promise<void> {
    await this.ensurePrivate();
    const binding = this.binding();
    if (!binding) throw new Error("Credential binding is unavailable");
    const { ref, files, ...metadata } = record;
    const body = JSON.stringify({
      ...metadata, target: this.originals.get(record.id) ?? metadata.target,
      provider: this.provider, generation: binding.generation,
      ref: ref && { provider: ref.provider, model: ref.model, id: ref.id, ...(ref.provider === "fal" && { queue: ref.queue }) },
      files: files?.map(({ filename, bytes }) => ({ filename, bytes: Buffer.from(bytes).toString("base64") })) ?? null,
    });
    const contents = JSON.stringify({ body, mac: this.mac(binding, body).toString("hex") });
    if (Buffer.byteLength(contents) > LIMIT) throw new Error("Paid job checkpoint exceeds its size limit");
    const path = this.filename(record.id);
    const temp = tempPathFor(path);
    const handle = await open(temp, "wx", 0o600);
    try {
      try {
        await handle.writeFile(contents);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, path);
      const directory = await open(this.root, constants.O_RDONLY | constants.O_DIRECTORY);
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
      this.admitted.set(record.id, { ...record, files: null });
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  }

  override async remove(id: string): Promise<void> {
    await unlink(this.filename(id)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    this.admitted.delete(id);
    this.originals.delete(id);
  }

  private filename(id: string): string {
    if (!ID.test(id)) throw new Error("Invalid paid job ID");
    return join(this.root, id.slice("byok:".length) + ".json");
  }

  private async ensurePrivate(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const stat = await lstat(this.root);
    if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) {
      throw new Error("Paid job recovery requires a private directory");
    }
  }

  private mac(binding: Binding, body: string): Buffer {
    return createHmac("sha256", binding.seal).update(body).digest();
  }
}
