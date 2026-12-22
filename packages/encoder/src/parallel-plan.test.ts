import { describe, expect, it } from 'vitest';
import { partitionRenderRange, validateRenderChunks } from './parallel-plan';

describe('parallel render planning', () => {
  it('partitions a range contiguously and balances remainder frames', () => {
    const range = { startFrame: 10, endFrame: 20 };
    const chunks = partitionRenderRange(range, { workers: 3 });
    expect(chunks).toEqual([
      { index: 0, startFrame: 10, endFrame: 14, frameCount: 4, isFirst: true, isLast: false },
      { index: 1, startFrame: 14, endFrame: 17, frameCount: 3, isFirst: false, isLast: false },
      { index: 2, startFrame: 17, endFrame: 20, frameCount: 3, isFirst: false, isLast: true },
    ]);
    expect(validateRenderChunks(chunks, range)).toBe(true);
  });

  it('caps workers and honors max chunk size without gaps', () => {
    const range = { startFrame: 0, endFrame: 5 };
    const chunks = partitionRenderRange(range, { workers: 3, maxChunkFrames: 2 });
    expect(chunks.map((chunk) => [chunk.startFrame, chunk.endFrame])).toEqual([[0, 2], [2, 4], [4, 5]]);
    expect(validateRenderChunks(chunks, range)).toBe(true);
  });

  it('handles a one-frame range and rejects invalid options', () => {
    expect(partitionRenderRange({ startFrame: 4, endFrame: 5 }, { workers: 4 })).toHaveLength(1);
    expect(() => partitionRenderRange({ startFrame: 0, endFrame: 0 })).toThrow(/endFrame/);
    expect(() => partitionRenderRange({ startFrame: 0, endFrame: 2 }, { workers: 0 })).toThrow(/workers/);
    expect(() => partitionRenderRange({ startFrame: 0, endFrame: 2 }, { maxChunkFrames: 0 })).toThrow(/maxChunkFrames/);
  });

  it('detects overlap, gaps, and forged chunk metadata', () => {
    const range = { startFrame: 0, endFrame: 4 };
    const chunks = partitionRenderRange(range, { workers: 2 });
    expect(validateRenderChunks(chunks, range)).toBe(true);
    expect(validateRenderChunks([{ ...chunks[0]!, endFrame: 3 }, chunks[1]!], range)).toBe(false);
    expect(validateRenderChunks([{ ...chunks[0]!, frameCount: 99 }, chunks[1]!], range)).toBe(false);
  });
});
