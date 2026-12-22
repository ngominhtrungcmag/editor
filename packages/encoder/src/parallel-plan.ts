/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** A contiguous, half-open frame range assigned to one render worker. */
export type RenderChunk = Readonly<{
  index: number;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  isFirst: boolean;
  isLast: boolean;
}>;

export type FrameRange = Readonly<{ startFrame: number; endFrame: number }>;

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

/**
 * Splits a frame range into balanced contiguous chunks.
 *
 * This only plans work. It does not start workers or encode media, which keeps
 * chunk boundaries testable before introducing GPU/audio concurrency.
 */
export function partitionRenderRange(
  range: FrameRange,
  options: { workers?: number; maxChunkFrames?: number } = {},
): RenderChunk[] {
  if (!Number.isSafeInteger(range.startFrame) || range.startFrame < 0) {
    throw new RangeError('startFrame must be a non-negative safe integer');
  }
  if (!Number.isSafeInteger(range.endFrame) || range.endFrame <= range.startFrame) {
    throw new RangeError('endFrame must be greater than startFrame');
  }

  const frameCount = range.endFrame - range.startFrame;
  const requestedWorkers = options.workers === undefined
    ? 1
    : positiveInteger(options.workers, 'workers');
  const maxChunkFrames = options.maxChunkFrames === undefined
    ? frameCount
    : positiveInteger(options.maxChunkFrames, 'maxChunkFrames');
  // `workers` is the preferred parallelism. A smaller max chunk size may
  // require more chunks than workers, which a scheduler can run in waves.
  const chunkCount = Math.min(
    frameCount,
    Math.max(requestedWorkers, Math.ceil(frameCount / maxChunkFrames)),
  );
  const chunks: RenderChunk[] = [];
  const baseSize = Math.floor(frameCount / chunkCount);
  const remainder = frameCount % chunkCount;
  let cursor = range.startFrame;

  for (let index = 0; index < chunkCount; index += 1) {
    const size = baseSize + (index < remainder ? 1 : 0);
    const endFrame = cursor + size;
    chunks.push({
      index,
      startFrame: cursor,
      endFrame,
      frameCount: size,
      isFirst: index === 0,
      isLast: index === chunkCount - 1,
    });
    cursor = endFrame;
  }
  return chunks;
}

/** Validates that chunks cover one frame range exactly once, in order. */
export function validateRenderChunks(chunks: readonly RenderChunk[], range: FrameRange): boolean {
  if (chunks.length === 0 || !Number.isSafeInteger(range.startFrame) || !Number.isSafeInteger(range.endFrame)) {
    return false;
  }
  let cursor = range.startFrame;
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    if (!chunk || chunk.index !== index || chunk.startFrame !== cursor
      || !Number.isSafeInteger(chunk.endFrame) || chunk.endFrame <= chunk.startFrame
      || chunk.frameCount !== chunk.endFrame - chunk.startFrame
      || chunk.isFirst !== (index === 0)
      || chunk.isLast !== (index === chunks.length - 1)) return false;
    cursor = chunk.endFrame;
  }
  return cursor === range.endFrame;
}
