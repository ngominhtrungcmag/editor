/** Pure preview policy for timeline decoder/cache requests. */
export type PreviewMode = 'idle' | 'playback' | 'scrub';
export type PreviewQuality = 'full' | 'half' | 'quarter';
export type PreviewPolicyInput = {
  sourceWidth: number; sourceHeight: number; viewportWidth: number; viewportHeight: number;
  devicePixelRatio?: number; mode?: PreviewMode; cachePressure?: number; frameBudgetMs?: number;
};
export type PreviewPolicy = {
  quality: PreviewQuality; scale: number; width: number; height: number;
  prefetchFrames: number; allowFrameDrop: boolean;
};
const QUALITY_SCALE: Record<PreviewQuality, number> = { full: 1, half: 0.5, quarter: 0.25 };
function positive(value: number, fallback: number): number { return Number.isFinite(value) && value > 0 ? value : fallback; }
function boundedDimension(value: number, source: number): number {
  if (source < 2) return source;
  return Math.min(source, Math.max(2, Math.floor(value / 2) * 2));
}
/** Chooses a bounded proxy tier. It never upscales a source. */
export function choosePreviewPolicy(input: PreviewPolicyInput): PreviewPolicy {
  const sourceWidth = positive(input.sourceWidth, 2);
  const sourceHeight = positive(input.sourceHeight, 2);
  const viewportWidth = positive(input.viewportWidth, sourceWidth);
  const viewportHeight = positive(input.viewportHeight, sourceHeight);
  const dpr = Math.min(2, positive(input.devicePixelRatio ?? 1, 1));
  const mode = input.mode ?? 'idle';
  const pressure = Math.min(1, Math.max(0, input.cachePressure ?? 0));
  const frameBudgetMs = positive(input.frameBudgetMs ?? 16.67, 16.67);
  const displayScale = Math.min(1, (viewportWidth * dpr) / sourceWidth, (viewportHeight * dpr) / sourceHeight);
  let quality: PreviewQuality = displayScale < 0.5 ? 'quarter' : displayScale < 0.9 ? 'half' : 'full';
  if (mode === 'scrub' || pressure >= 0.8 || frameBudgetMs < 12) quality = 'quarter';
  else if (mode === 'playback' || pressure >= 0.55 || frameBudgetMs < 16) {
    if (quality === 'full') quality = 'half';
  }
  const scale = Math.min(1, displayScale, QUALITY_SCALE[quality]);
  return {
    quality,
    scale,
    width: boundedDimension(sourceWidth * scale, sourceWidth),
    height: boundedDimension(sourceHeight * scale, sourceHeight),
    prefetchFrames: mode === 'scrub' ? 1 : mode === 'playback' ? 3 : 5,
    allowFrameDrop: mode === 'playback' || mode === 'scrub',
  };
}
