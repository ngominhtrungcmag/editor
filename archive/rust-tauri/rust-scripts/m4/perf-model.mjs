// SPDX-License-Identifier: MPL-2.0

export const warmups = 3
export const shortSamples = 20
export const longSamples = 3
export const longSeconds = 2
export const gpuArms = ['canvas', 'preview', 'canvas-capture', 'capture']
export const canvasArms = ['canvas', 'canvas-capture']

export function workloads(subset) {
  const bounded = [10, 100].flatMap((nodes) => [30, 60].map((fps) => ({
    width: 960, height: 540, fps, nodes, mixed: false,
  })))
  const full = [1080, 2160].flatMap((height) => [30, 60].flatMap((fps) =>
    [10, 100, 1000, 5000].map((nodes) => ({ width: height * 16 / 9, height, fps, nodes, mixed: true }))))
  const matrix = subset
    ? [bounded[0], { ...bounded[0], mixed: true }, full[0]]
    : [...bounded, { ...bounded[0], nodes: 1000 }, { ...bounded[0], mixed: true }, ...full]
  return matrix.map((spec) => ({
    ...spec, id: `${spec.width}x${spec.height}-${spec.fps}-${spec.nodes}-${spec.mixed ? 'mixed' : 'solid'}`,
  }))
}

export function armOrder(arms, index) {
  return index % 2 ? [...arms].reverse() : arms
}

export function stats(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const percentile = (p) => sorted[Math.ceil(sorted.length * p) - 1]
  return {
    n: sorted.length, min: sorted[0], p50: (sorted[mid] + sorted[Math.ceil(sorted.length / 2) - 1]) / 2,
    p95: percentile(0.95), p99: percentile(0.99), max: sorted.at(-1),
  }
}
