export type FrameMetrics = {
  scale: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
};

export type TitleLayout = {
  lines: string[];
  fontSize: number;
  lineHeight: number;
};

export function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** The brand's snappyOut curve, cubicBezier(0,0.6,0.4,1). */
export function snappyOut(value: number): number {
  const target = clamp(value);
  if (target === 0 || target === 1) return target;
  let low = 0;
  let high = 1;
  for (let iteration = 0; iteration < 12; iteration += 1) {
    const t = (low + high) / 2;
    const x = 3 * (1 - t) ** 2 * t * 0 + 3 * (1 - t) * t ** 2 * 0.4 + t ** 3;
    if (x < target) low = t;
    else high = t;
  }
  const t = (low + high) / 2;
  return 3 * (1 - t) ** 2 * t * 0.6 + 3 * (1 - t) * t ** 2 + t ** 3;
}

export function motionDuration(durationSeconds: number, preferredSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0.001;
  return Math.max(0.001, Math.min(preferredSeconds, durationSeconds * 0.7));
}

/** Progress reaches one before the clip ends and stays there through the hold. */
export function progressAt(
  timeSeconds: number,
  startSeconds: number,
  endSeconds: number,
  preferredSeconds: number,
): number {
  const duration = Math.max(0.001, endSeconds - startSeconds);
  const activeDuration = motionDuration(duration, preferredSeconds);
  return snappyOut(clamp((timeSeconds - startSeconds) / activeDuration));
}

export function staggeredProgress(
  timeSeconds: number,
  startSeconds: number,
  endSeconds: number,
  index: number,
  count: number,
  preferredSeconds: number,
): number {
  const duration = Math.max(0.001, endSeconds - startSeconds);
  const activeDuration = motionDuration(duration, preferredSeconds);
  const safeCount = Math.max(1, count);
  const stagger = Math.min(0.1, (activeDuration / (safeCount + 1)) * 0.35);
  const entrance = Math.min(0.45, activeDuration * 0.5);
  return snappyOut(clamp((timeSeconds - startSeconds - index * stagger) / entrance));
}

export function interpolateExact(from: number, to: number, progress: number): number {
  return progress >= 1 ? to : from + (to - from) * clamp(progress);
}

export function frameMetrics(width: number, height: number): FrameMetrics {
  const scale = Math.min(width, height) / 1080;
  const margin = 64 * scale;
  const portrait = height > width;
  return {
    scale,
    left: margin,
    right: portrait ? width - 180 * scale : width - margin,
    top: portrait ? 200 * scale : margin,
    bottom: portrait ? height - 400 * scale : height - margin,
  };
}

function wrapLine(line: string, maxCharacters: number): string[] {
  const words = line.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const output: string[] = [];
  let current = "";
  for (const word of words) {
    if (word.length > maxCharacters) {
      if (current) output.push(current);
      current = "";
      for (let offset = 0; offset < word.length; offset += maxCharacters) {
        output.push(word.slice(offset, offset + maxCharacters));
      }
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > maxCharacters) {
      output.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) output.push(current);
  return output;
}

export function fitTitleLayout(
  requestedLines: readonly string[],
  width: number,
  height: number,
  preferredFontSize: number,
): TitleLayout {
  let fontSize = preferredFontSize;
  let lines = requestedLines.length > 0 ? [...requestedLines] : [""];
  for (let iteration = 0; iteration < 6; iteration += 1) {
    const maxCharacters = Math.max(1, Math.floor(width / (fontSize * 0.55)));
    lines = requestedLines.flatMap((line) => wrapLine(line, maxCharacters));
    const longest = Math.max(1, ...lines.map((line) => line.length));
    const lineHeight = fontSize * 1.12;
    const fitScale = Math.min(
      1,
      width / (longest * fontSize * 0.55),
      height / (Math.max(1, lines.length) * lineHeight),
    );
    if (fitScale >= 0.999) return { lines, fontSize, lineHeight };
    fontSize = Math.max(1, fontSize * fitScale * 0.98);
  }
  return { lines, fontSize, lineHeight: fontSize * 1.12 };
}

export function validateBarValues(values: readonly { label: string; value: number }[]): void {
  for (const item of values) {
    if (!Number.isFinite(item.value) || item.value < 0) {
      throw new Error(`BarChart values must be finite and non-negative. "${item.label}" was ${item.value}.`);
    }
  }
}

export function chartMaximum(values: readonly { value: number }[], maxValue?: number): number {
  if (maxValue !== undefined && (!Number.isFinite(maxValue) || maxValue < 0)) {
    throw new Error(`BarChart maxValue must be finite and non-negative. Received ${maxValue}.`);
  }
  return Math.max(1, maxValue ?? Math.max(0, ...values.map((item) => item.value), 0));
}

export function barHeight(value: number, maximum: number, chartHeight: number, progress: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`BarChart values must be finite and non-negative. Received ${value}.`);
  }
  return Math.round(chartHeight * (value / Math.max(1, maximum)) * clamp(progress));
}
