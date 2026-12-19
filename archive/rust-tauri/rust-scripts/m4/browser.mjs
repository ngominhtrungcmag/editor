// SPDX-License-Identifier: MPL-2.0
import init, * as wasm from 'm4-wasm'
import bytes from 'm4-wasm-bytes'
import { createPilot, openBrowserGpu } from './gpu.mjs'
import { openFixtures } from './fixtures.mjs'

function require(condition, message) {
  if (!condition) throw new Error(message)
}

const pixel = (pixels, width, x, y) => Array.from(pixels.subarray(4 * (y * width + x), 4 * (y * width + x) + 4))
const near = (a, b, limit) => a.every((value, i) => Math.abs(value - b[i]) <= limit)

function compare(canvas, gpu, width, height) {
  require(gpu.length === canvas.length, 'readback size')
  // SSIM per premultiplied RGBA channel over the fixture. Check edge and
  // interior separately so the transparent area cannot mask a regression.
  const ssim = []
  const n = width * height
  for (let c = 0; c < 4; c++) {
    let x = 0, y = 0, xx = 0, yy = 0, xy = 0
    for (let i = c; i < canvas.length; i += 4) {
      const a = canvas[i], b = gpu[i]
      x += a; y += b; xx += a * a; yy += b * b; xy += a * b
    }
    x /= n
    y /= n
    const c1 = (255 * 0.01) ** 2
    const c2 = (255 * 0.03) ** 2
    ssim.push((2 * x * y + c1) * (2 * (xy / n - x * y) + c2) /
      ((x * x + y * y + c1) * (xx / n - x * x + yy / n - y * y + c2)))
  }
  const regions = { edge: { pixels: 0, errors: 0, max: 0 }, interior: { pixels: 0, errors: 0, max: 0 },
    clear: { pixels: 0, errors: 0, max: 0 } }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = pixel(canvas, width, x, y)
      const edge = [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([dx, dy]) =>
        !near(value, pixel(canvas, width, Math.max(0, Math.min(width - 1, x + dx)),
          Math.max(0, Math.min(height - 1, y + dy))), 3))
      const actual = pixel(gpu, width, x, y)
      const region = edge ? regions.edge : value[3] ? regions.interior : regions.clear
      const delta = Math.max(...value.map((v, c) => Math.abs(v - actual[c])))
      region.pixels++
      region.errors += delta
      region.max = Math.max(region.max, delta)
    }
  }
  for (const region of Object.values(regions)) region.meanMaxError = region.errors / region.pixels
  return { ssim, regions }
}

function checkGolden(name, scene, canvas, gpu) {
  const { width, height } = scene
  const result = compare(canvas, gpu, width, height)
  const samples = [[0, 0, [0, 0, 0, 0]]]
  if (name === 'integer') samples.push([8, 6, [15, 182, 100, 255]], [50, 14, [0, 0, 0, 0]])
  if (name === 'overlap') samples.push([12, 12, [128, 0, 0, 128]], [68, 60, [0, 0, 128, 128]],
    [40, 40, [64, 0, 128, 192]])
  result.samples = samples.map(([x, y, expected]) => ({
    x, y, expected, canvas: pixel(canvas, width, x, y), gpu: pixel(gpu, width, x, y),
  }))
  result.pass = result.samples.every(({ expected, canvas, gpu }) => {
    const limit = expected[3] && name === 'overlap' ? 1 : 0
    return near(canvas, expected, limit) && near(gpu, expected, limit)
  })
  const { edge, interior, clear } = result.regions
  if (name === 'integer') result.pass &&= edge.max === 0 && interior.max === 0 && clear.max === 0
  if (name === 'overlap') {
    result.pass &&= canvas.every((value, i) => {
      const alpha = canvas[i - i % 4 + 3]
      return Math.abs(value - gpu[i]) <= (alpha ? 1 : 0)
    })
  }
  if (name === 'curves') result.pass &&= Math.min(...result.ssim) >= 0.99 &&
    edge.pixels > 0 && edge.meanMaxError <= 22 && edge.max <= 110 &&
    interior.pixels > 0 && interior.max <= 5 && clear.max <= 5
  return result
}

globalThis.runM4 = async () => {
  const fixtures = openFixtures()
  const evidence = { status: 'HOLD', cold: {}, golden: {}, runs: [], runtime: navigator.userAgent }
  let active = fixtures[0]
  let gpu
  try {
    const pilot = createPilot({
      async loadWasm() {
        const start = performance.now()
        await init({ module_or_path: bytes })
        evidence.cold.wasmMs = performance.now() - start
        return wasm
      },
      async openGpu() {
        const start = performance.now()
        try {
          gpu = await openBrowserGpu()
          evidence.adapter = gpu.info
          return gpu
        } finally {
          evidence.cold.webgpuMs = performance.now() - start
        }
      },
      fallback: () => active.canvasFrame(),
    })
    const start = performance.now()
    const first = await pilot(active.snapshot())
    evidence.cold.firstFrameMs = performance.now() - start
    const canvasStart = performance.now()
    active.canvasFrame()
    evidence.cold.canvasFrameMs = performance.now() - canvasStart
    if (first.arm !== 'gpu') {
      evidence.error = first.reason
      return evidence
    }
    for (const fixture of fixtures) {
      active = fixture
      const scene = fixture.snapshot()
      const canvas = fixture.canvasFrame()
      const gpuFrame = await pilot(scene)
      require(gpuFrame.arm === 'gpu', fixture.name + ': ' + gpuFrame.reason)
      evidence.golden[fixture.name] = checkGolden(fixture.name, scene, canvas, gpuFrame.pixels)
      // Alternate the first arm each pair. Both arms produce CPU-readable
      // RGBA, including snapshot/build/readback for GPU and canvas extraction.
      for (let pair = 0; pair < 23; pair++) {
        const order = pair % 2 ? ['gpu', 'canvas'] : ['canvas', 'gpu']
        const sample = { fixture: fixture.name, pair, warmup: pair < 3, order }
        for (const arm of order) {
          const start = performance.now()
          if (arm === 'gpu') {
            const result = await pilot(fixture.snapshot())
            require(result.arm === 'gpu', result.reason)
          } else {
            fixture.canvasFrame()
          }
          sample[arm + 'Ms'] = performance.now() - start
        }
        evidence.runs.push(sample)
      }
    }
    const scene = active.snapshot()
    const unsupported = structuredClone(scene)
    unsupported.nodes[0].children[0].clips = ['clip-id']
    const rejected = await pilot(unsupported)
    require(rejected.arm === 'canvas' && rejected.reason === 'unsupported', 'whole scene fallback')
    require(near(rejected.pixels, active.canvasFrame(), 0), 'fallback output differs')
    require((await pilot(scene)).arm === 'gpu', 'unsupported scene tripped breaker')
    gpu.destroy()
    await gpu.lost
    const lost = await pilot(scene)
    require(lost.arm === 'canvas' && lost.reason === 'device-lost', 'device loss fallback')
    require((await pilot(scene)).reason === 'device-lost', 'device loss breaker')
    evidence.fallback = { unsupported: rejected.reason, lost: lost.reason }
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
