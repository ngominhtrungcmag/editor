/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHmac, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { imageOutput, MAX_MEDIA_BYTES, mp4Output, validateFalJob } from "@diffusionstudio/ai-providers";
import { ByokError, byokFindModel } from "@diffusionstudio/dapi";
import { FalRecovery, type RecoveryRecord } from "../../desktop/src/ai-providers/fal-recovery";
import { tempPathFor } from "../../desktop/src/atomic";

export type Binding = { generation: string; seal: string };
const ID = /^byok:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const LIMIT = Math.ceil(MAX_MEDIA_BYTES / 3) * 4 + 32 * 1024;

// The Keychain binding authorizes and authenticates the entire checkpoint,
// including the original destination, source and provider reference.
export class BoundFalRecovery extends FalRecovery {
  private readonly admitted = new Map<string, RecoveryRecord>();

  constructor(private readonly root: string, private readonly source: RecoveryRecord["source"], private readonly binding: () => Binding | undefined) {
    super(root);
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

  override async load(): Promise<RecoveryRecord[]> {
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
        if (data.generation !== binding.generation || data.provider !== "fal" || data.id !== id ||
            !byokFindModel("fal", data.model) || !Number.isSafeInteger(data.createdAt) ||
            data.createdAt > Date.now() || data.source !== this.source ||
            !isAbsolute(data.target.projectDir) || typeof data.target.projectId !== "string") continue;
        const ref = data.ref === null ? null : validateFalJob(data.ref);
        if (ref && ref.model !== data.model) continue;
        let files: RecoveryRecord["files"] = null;
        if (data.files !== null) {
          if (!ref || !Array.isArray(data.files) || data.files.length !== ref.queue.numImages) continue;
          const format = ref.queue.outputFormat;
          files = data.files.map(({ filename, bytes }: { filename: string; bytes: string }) => {
            const decoded = Buffer.from(bytes, "base64");
            return { filename, ...(format === "mp4" ? mp4Output(decoded) : imageOutput(decoded, format)) };
          });
        }
        const record: RecoveryRecord = { id, ref, files, target: data.target, source: data.source, model: data.model, createdAt: data.createdAt };
        if (this.expired(record)) {
          await this.remove(id);
          continue;
        }
        this.admitted.set(id, { ...record, files: null });
        records.push(record);
      } catch {
        // An unreadable or unauthenticated checkpoint never authorizes polling.
      }
    }
    return records.sort((left, right) => left.createdAt - right.createdAt);
  }

  override async reserve(record: RecoveryRecord): Promise<void> {
    for (const [id, checkpoint] of this.admitted) {
      if (this.expired(checkpoint)) await this.remove(id);
    }
    if (this.admitted.size >= 8) {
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
      ...metadata, provider: "fal", generation: binding.generation,
      ref: ref && { provider: ref.provider, model: ref.model, id: ref.id, queue: ref.queue },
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
