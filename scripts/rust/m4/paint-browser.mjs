// SPDX-License-Identifier: MPL-2.0
import init, * as wasm from 'm4-wasm'
import bytes from 'm4-wasm-bytes'
import { openPaintFixtures } from './paint-fixtures.mjs'
import { createPaintPilot, openPaintGpu } from './paint-gpu.mjs'

function require(condition, message) {
  if (!condition) throw new Error(message)
}

const digest = async (data) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
  (byte) => byte.toString(16).padStart(2, '0')).join('')
const pixel = (data, offset) => Array.from(data.subarray(offset, offset + 4))
const delta = (a, b) => Math.max(...a.map((value, i) => Math.abs(value - b[i])))
const supportOffsets = [
  [-2, -2], [-1, -2], [0, -2], [1, -2],
  [-2, -1], [1, -1], [-2, 0], [1, 0],
  [-2, 1], [-1, 1], [0, 1], [1, 1],
]

function hasInwardSupport(canvas, gpu, width, height, x, y, alpha) {
  return supportOffsets.some(([dx, dy]) => {
    const px = x + dx, py = y + dy
    if (px < 0 || py < 0 || px + 1 >= width || py + 1 >= height) return false
    for (let row = py; row <= py + 1; row++) {
      for (let column = px; column <= px + 1; column++) {
        const offset = (row * width + column) * 4 + 3
        if (canvas[offset] <= alpha || gpu[offset] <= alpha) return false
      }
    }
    return true
  })
}

export async function golden({ width, height }, probes, canvas, gpu) {
  require(canvas.length === gpu.length && canvas.length === width * height * 4, 'golden readback size')
  const ssim = []
  const count = width * height
  const c1 = (255 * 0.01) ** 2
  const c2 = (255 * 0.03) ** 2
  for (let channel = 0; channel < 4; channel++) {
    let x = 0, y = 0, xx = 0, yy = 0, xy = 0
    for (let i = channel; i < canvas.length; i += 4) {
      const a = canvas[i], b = gpu[i]
      x += a; y += b; xx += a * a; yy += b * b; xy += a * b
    }
    x /= count
    y /= count
    ssim.push((2 * x * y + c1) * (2 * (xy / count - x * y) + c2) /
      ((x * x + y * y + c1) * (xx / count - x * x + yy / count - y * y + c2)))
  }
  const regions = Object.fromEntries(['edge', 'interior', 'clear'].map((key) =>
    [key, { pixels: 0, totalError: 0, max: 0, alphaMax: 0 }]))
  let missingInterior = 0
  let missingEdge = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4
      const expected = pixel(canvas, index)
      const actual = pixel(gpu, index)
      const edge = [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([dx, dy]) => {
        const px = Math.max(0, Math.min(width - 1, x + dx))
        const py = Math.max(0, Math.min(height - 1, y + dy))
        return delta(expected, pixel(canvas, (py * width + px) * 4)) > 15
      })
      const region = edge ? regions.edge : expected[3] !== 0 ? regions.interior : regions.clear
      const error = delta(expected, actual)
      region.pixels++
      region.totalError += error
      region.max = Math.max(error, region.max)
      region.alphaMax = Math.max(Math.abs(expected[3] - actual[3]), region.alphaMax)
      if (!edge && expected[3] >= 24 && actual[3] <= 4) missingInterior++
      if (edge && expected[3] >= 24 && expected[3] - actual[3] >= 20) {
        // Antialiasing can redistribute coverage to adjacent pixels.
        let alphaLoss = 0
        for (let py = Math.max(0, y - 1); py <= Math.min(height - 1, y + 1); py++) {
          for (let px = Math.max(0, x - 1); px <= Math.min(width - 1, x + 1); px++) {
            const alpha = (py * width + px) * 4 + 3
            alphaLoss += canvas[alpha] - gpu[alpha]
          }
        }
        // Both images can keep the filled area while coverage differs at its fringe.
        if (alphaLoss >= 20 && !hasInwardSupport(canvas, gpu, width, height, x, y, expected[3])) missingEdge++
      }
    }
  }
  for (const region of Object.values(regions)) region.meanMaxError = region.totalError / Math.max(region.pixels, 1)
  const samples = [[0, 0, 0], ...probes].map(([x, y, alpha]) => {
    const index = (y * width + x) * 4
    const expected = pixel(canvas, index)
    const actual = pixel(gpu, index)
    const pass = alpha === 0 ? expected.every((v) => v === 0) && actual.every((v) => v === 0)
      : expected[3] >= 24 && actual[3] >= 24 && delta(expected, actual) <= 8
    return { x, y, expected, actual, pass }
  })
  const { edge, interior, clear } = regions
  const pass = Math.min(...ssim) >= 0.99 && missingInterior === 0 && samples.every((sample) => sample.pass) &&
    missingEdge === 0 &&
    edge.pixels > 0 && edge.meanMaxError <= 22 && edge.max <= 110 && edge.alphaMax <= 110 &&
    interior.pixels > 0 && interior.max <= 8 && interior.alphaMax <= 8 && clear.pixels > 0 && clear.max === 0
  return { pass, ssim, regions, missingInterior, missingEdge, samples, sha256: { canvas: await digest(canvas), gpu: await digest(gpu) } }
}

function summary(samples) {
  const sorted = samples.slice().sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const p50 = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  const percentile = (p) => sorted[Math.ceil(sorted.length * p) - 1]
  return { min: sorted[0], p50, p95: percentile(0.95), p99: percentile(0.99), max: sorted.at(-1) }
}

globalThis.runM4 = async () => {
  const evidence = { status: 'HOLD', cold: {}, golden: {}, runs: [], summary: {}, runtime: navigator.userAgent }
  let fixtures = []
  let active
  let gpu
  try {
    fixtures = openPaintFixtures()
    active = fixtures[0]
    const pilot = createPaintPilot({
      async loadWasm() {
        const start = performance.now()
        await init({ module_or_path: bytes })
        evidence.cold.wasmMs = performance.now() - start
        return wasm
      },
      async openGpu() {
        const start = performance.now()
        try {
          gpu = await openPaintGpu()
          evidence.adapter = gpu.info
          return gpu
        } catch (error) {
          evidence.gpuSetupError = error.message
          throw error
        } finally {
          evidence.cold.webgpuMs = performance.now() - start
        }
      },
      fallback: (scene) => active.canvasFrame(scene.timing.frame),
    })
    async function gpuFrame(frame) {
      const result = await pilot(active.snapshot(frame))
      require(result.arm === 'gpu', active.name + ': ' + result.reason)
      return result.pixels
    }
    const canvasStart = performance.now()
    active.canvasFrame()
    evidence.cold.canvasMs = performance.now() - canvasStart
    const gpuStart = performance.now()
    await gpuFrame(5)
    evidence.cold.gpuMs = performance.now() - gpuStart

    for (const fixture of fixtures.slice(0, -1)) {
      active = fixture
      const { name, frames } = fixture
      const snapshot = fixture.snapshot()
      evidence.golden[name] = await golden(snapshot, fixture.probes, fixture.canvasFrame(), await gpuFrame(5))
      evidence.golden[name].inputSha256 = await digest(new TextEncoder().encode(JSON.stringify(snapshot)))
      if (frames > 1) {
        const frame = 18
        evidence.golden[name + '-late'] = await golden(fixture.snapshot(frame), [[32, 25, 0], [622, 329]],
          fixture.canvasFrame(frame), await gpuFrame(frame))
      }
      const runs = []
      for (let pair = 0; pair < (frames === 1 ? 23 : 6); pair++) {
        const order = pair % 2 ? ['gpu', 'canvas'] : ['canvas', 'gpu']
        const sample = { fixture: name, frames, pair, order, warmup: pair < 3 }
        for (const arm of order) {
          const start = performance.now()
          for (let i = 0; i < frames; i++) {
            const frame = frames === 1 ? 5 : i
            if (arm === 'gpu') await gpuFrame(frame)
            else fixture.canvasFrame(frame)
          }
          sample[arm + 'Ms'] = performance.now() - start
        }
        evidence.runs.push(sample)
        if (!sample.warmup) runs.push(sample)
      }
      evidence.summary[name] = { canvas: summary(runs.map((run) => run.canvasMs)), gpu: summary(runs.map((run) => run.gpuMs)) }
    }

    active = fixtures[2]
    const scene = active.snapshot()
    const canvasHash = await digest(active.canvasFrame())
    const unsupported = fixtures.at(-1)
    active = unsupported
    const unsupportedHash = await digest(unsupported.canvasFrame())
    const rejected = await pilot(unsupported.snapshot())
    require(rejected.arm === 'canvas' && rejected.reason === 'unsupported' &&
      unsupportedHash !== canvasHash && await digest(rejected.pixels) === unsupportedHash,
    'unsupported multiply group must fall back to the complete Canvas frame')
    active = fixtures[2]
    await gpuFrame(5)
    active = fixtures[0]
    await gpuFrame(5)
    active = fixtures[2]
    await gpuFrame(5)
    gpu.destroy()
    await gpu.lost
    const lost = await pilot(scene)
    require(lost.arm === 'canvas' && lost.reason === 'device-lost' && await digest(lost.pixels) === canvasHash, 'device loss fallback')
    require((await pilot(scene)).reason === 'device-lost', 'device loss breaker')
    evidence.fallback = {
      unsupported: rejected.reason, lost: lost.reason, resize: 'PASS', unsupportedHash, deviceLossCanvasHash: canvasHash,
    }

    if (Object.values(evidence.golden).every(({ pass }) => pass)) evidence.status = 'PASS'
    else evidence.error = 'golden mismatch'
  } catch (error) {
    evidence.error = error.stack ?? String(error)
  } finally {
    gpu?.destroy()
    for (const fixture of fixtures) fixture.dispose()
  }
  return evidence
}
