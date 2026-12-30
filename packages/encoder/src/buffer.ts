/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { BufferTarget, StreamTarget, Target } from 'mediabunny';
import type { StreamTargetChunk } from 'mediabunny';

import type { ContainerFormat, WritableFileTarget } from './types';

export class TargetBuffer {
  public target: Target;
  public fastStart: false | 'in-memory';
  public handle: FileSystemFileHandle | WritableFileTarget | undefined;
  private movie: { position: number; data: Uint8Array<ArrayBuffer> } | undefined;
  private abortMovie: (() => Promise<void>) | undefined;

  public constructor(
    target: StreamTarget | BufferTarget,
    fastStart: false | 'in-memory',
    handle: FileSystemFileHandle | WritableFileTarget | undefined
  ) {
    this.target = target;
    this.fastStart = fastStart;
    this.handle = handle;
  }

  public static async create(
    handle?: FileSystemFileHandle | WritableFileTarget,
    trailingMovie = false,
  ): Promise<TargetBuffer> {
    if (handle) {
      const fileStream = await handle.createWritable();
      if (!trailingMovie) return new TargetBuffer(new StreamTarget(fileStream, { chunked: true }), false, handle);

      const writer = fileStream.getWriter();
      let canceled = false;
      const stream = new WritableStream<StreamTargetChunk>({
        write: chunk => writer.write(chunk),
        async close() {
          const movie = buffer.movie;
          try {
            if (canceled || !movie) {
              await writer.abort();
              return;
            }
            await writer.write({ type: 'write', ...movie });
            await writer.close();
          } catch (error) {
            await writer.abort(error).catch(() => {});
            throw error;
          } finally {
            writer.releaseLock();
          }
        },
        async abort(error) {
          try { await writer.abort(error); } finally { writer.releaseLock(); }
        },
      });
      const buffer = new TargetBuffer(new StreamTarget(stream, { chunked: true }), false, handle);
      buffer.abortMovie = async () => {
        canceled = true;
        // Mediabunny's cancel closes (rather than aborts) its StreamTarget.
        // Abort the actual file even if the target failed before closing it.
        if (stream.locked) await writer.abort();
        else await stream.abort();
      };
      return buffer;
    }

    return new TargetBuffer(new BufferTarget(), trailingMovie ? false : 'in-memory', undefined);
  }

  public replaceTrailingMovie(data: Uint8Array<ArrayBuffer>, position: number) {
    this.movie = { position, data };
  }

  /** Abort a failed edited export before the file target commits partial data. */
  public async abortEdit(): Promise<void> {
    await this.abortMovie?.();
  }

  public async close(format: ContainerFormat = 'mp4'): Promise<Blob | undefined> {
    if (this.target instanceof BufferTarget) {
      if (!this.target.buffer) return;
      if (this.movie) {
        return new Blob([new Uint8Array(this.target.buffer, 0, this.movie.position), this.movie.data], { type: mimeTypes[format] });
      }
      return new Blob([this.target.buffer], { type: mimeTypes[format] });
    }

    return undefined;
  }
}

const mimeTypes: Record<ContainerFormat, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  ogg: 'audio/ogg',
  mov: 'video/quicktime',
};
