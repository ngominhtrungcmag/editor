import { describe, expect, it } from 'vitest';
import { choosePreviewPolicy } from './preview-quality';

describe('choosePreviewPolicy', () => {
  it('fits a source to a smaller viewport without upscaling', () => {
    expect(choosePreviewPolicy({ sourceWidth: 3840, sourceHeight: 2160, viewportWidth: 960, viewportHeight: 540, devicePixelRatio: 1 })).toMatchObject({ quality: 'quarter', scale: 0.25, width: 960, height: 540 });
  });
  it('uses a lower tier during scrubbing and limits prefetch', () => {
    expect(choosePreviewPolicy({ sourceWidth: 1920, sourceHeight: 1080, viewportWidth: 1920, viewportHeight: 1080, mode: 'scrub' })).toMatchObject({ quality: 'quarter', scale: 0.25, prefetchFrames: 1, allowFrameDrop: true });
  });
  it('reduces playback quality under cache pressure', () => {
    expect(choosePreviewPolicy({ sourceWidth: 1920, sourceHeight: 1080, viewportWidth: 1280, viewportHeight: 720, mode: 'idle', cachePressure: 0.9 })).toMatchObject({ quality: 'quarter', scale: 0.25, allowFrameDrop: false });
  });
  it('uses a bounded prefetch radius for normal playback', () => {
    expect(choosePreviewPolicy({ sourceWidth: 1920, sourceHeight: 1080, viewportWidth: 1920, viewportHeight: 1080, mode: 'playback' })).toMatchObject({ quality: 'half', scale: 0.5, prefetchFrames: 3 });
  });
  it('never rounds an odd source dimension above the source size', () => {
    const policy = choosePreviewPolicy({ sourceWidth: 1919, sourceHeight: 1079, viewportWidth: 1919, viewportHeight: 1079 });
    expect(policy.width).toBeLessThanOrEqual(1919);
    expect(policy.height).toBeLessThanOrEqual(1079);
  });

  it('falls back to safe dimensions for invalid inputs', () => {
    const policy = choosePreviewPolicy({ sourceWidth: Number.NaN, sourceHeight: 0, viewportWidth: 0, viewportHeight: -1 });
    expect(policy.width).toBe(2);
    expect(policy.height).toBe(2);
    expect(policy.quality).toBe('full');
  });

  it('uses quarter quality for a tight frame budget and clamps cache pressure', () => {
    expect(choosePreviewPolicy({ sourceWidth: 1920, sourceHeight: 1080, viewportWidth: 1920, viewportHeight: 1080, frameBudgetMs: 8, cachePressure: 2 })).toMatchObject({ quality: 'quarter', allowFrameDrop: false });
  });
});
