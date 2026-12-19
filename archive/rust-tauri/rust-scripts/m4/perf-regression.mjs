// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { longSamples, longSeconds, shortSamples, warmups, workloads } from './perf-model.mjs'

const mocks = new Map([
  ['m4-wasm', 'export default async () => ({ memory: { buffer: new ArrayBuffer(1) } }); export const abi_version = () => 1, tessellate = () => new Float32Array()'],
  ['m4-wasm-bytes', 'export default null'],
  ['./perf-stage.mjs', 'export const background = [], openStage = (...args) => globalThis.perfFixtures.openStage(...args)'],
  ['./perf-gpu.mjs', 'export const openGpu = (...args) => globalThis.perfFixtures.openGpu(...args)'],
])
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (mocks.has(specifier)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(mocks.get(specifier)), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
try {
  await import('./perf-browser.mjs')
} finally {
  hooks.deregister()
}

const [spec] = workloads(true)
const shortDraws = 2 + 2 * (warmups + shortSamples)
const longDraws = 2 * longSamples * spec.fps * longSeconds
let loss
let lossDevice
let deviceCount
let draws
let raf
let color
let width
const canvas = () => ({
  width: spec.width, isConnected: false,
  remove() { this.isConnected = false; this.width = 0 },
})
function pixels() {
  const rgba = new Uint8Array(width * 2 * 4)
  for (let i = 0; i < width * 2; i++) {
    if (i % width) rgba.set([color, 0, 0, 255], i * 4)
  }
  return rgba
}

globalThis.devicePixelRatio = 1
globalThis.requestAnimationFrame = (callback) => queueMicrotask(() => callback(raf++ * 1000 / spec.fps))
globalThis.document = { body: { replaceChildren(surface) { surface.isConnected = true } } }
globalThis.perfFixtures = {
  openStage(spec, project) {
    const surface = canvas()
    return {
      canvas: surface,
      update(scene) { color = 64 + scene + project; width = surface.width },
      snapshot: () => ({
        version: 1, width: spec.width, height: spec.height, timing: { frame: 0, fps: spec.fps },
        capabilities: spec.mixed ? ['solid', 'source-over', 'gradient'] : ['solid', 'source-over'],
        assets: [], nodes: [],
      }),
      render() {},
      read: pixels,
      resize(width) { surface.width = width },
      dispose: () => surface.remove(),
    }
  },
  async openGpu() {
    const surface = canvas()
    const device = deviceCount++
    let destroyed = false
    return {
      canvas: surface,
      info: { timestamps: true },
      failure: () => destroyed || (device === lossDevice && draws >= loss) ? 'device-lost' : undefined,
      async draw(_, __, { capture, timestamp }) {
        draws++
        return { stats: { submitMs: 1, ...(timestamp && { gpuPassNs: 1 }) }, pixels: capture ? pixels() : undefined }
      },
      resize() {},
      lose() { destroyed = true },
      lost: Promise.resolve({ reason: 'destroyed' }),
      dispose: () => surface.remove(),
    }
  },
}

async function run(loseAt = Infinity, device = 0) {
  loss = loseAt
  lossDevice = device
  deviceCount = draws = raf = 0
  return globalThis.runPerf(true)
}

const lostAfterShort = await run(shortDraws + 1)
assert.equal(lostAfterShort.error, 'long preview: expected webgpu, got canvas (device-lost)')
assert.equal(lostAfterShort.status, 'HOLD')
assert.equal(lostAfterShort.invalid, true)
const interrupted = lostAfterShort.workloads[0]
assert.equal(interrupted.invalid, true)
assert.equal(interrupted.short.length, warmups + shortSamples)
const preview = interrupted.long[0].arms.preview
assert.deepEqual(preview.frames.map(({ backend }) => backend), ['webgpu', 'canvas'])
assert.equal(preview.frames[1].invalid, true)
assert.equal(preview.frames[1].fallbackReason, 'device-lost')
assert.equal(typeof preview.frames[1].canvasRenderMs, 'number')
assert.equal(preview.summary, undefined)
assert.equal(interrupted.longSummary, undefined)
assert.equal(interrupted.comparison, undefined)

for (const [loseAt, phase, index] of [[2, 'warmup', 0], [2 + 2 * warmups, 'short', warmups]]) {
  const report = await run(loseAt)
  assert.match(report.error, new RegExp(`^${phase} .*: expected webgpu, got canvas`))
  const failed = Object.values(report.workloads[0].short[index].arms).find(({ invalid }) => invalid)
  assert.equal(failed.backend, 'canvas')
  assert.equal(report.workloads[0].summary, undefined)
}

const lostAtParity = await run(shortDraws + longDraws)
assert.match(lostAtParity.error, /^parity preview: expected webgpu, got canvas/)
const [failedParity] = lostAtParity.workloads[0].parity
assert.equal(failedParity.candidate.backend, 'canvas')
assert.equal(failedParity.pass, false)
assert.equal(failedParity.gpuSha256, undefined)

const lostAtReset = await run(0, 2)
assert.match(lostAtReset.error, /^lifecycle reset capture: expected webgpu, got canvas/)
assert.equal(lostAtReset.lifecycle.frames.reset.invalid, true)

const healthy = await run()
assert.equal(healthy.status, 'COMPLETE', healthy.error)
assert.equal(healthy.lifecycle.frames.fallback.backend, 'canvas')
assert.equal(healthy.lifecycle.frames.reset.backend, 'webgpu')
const [eligible, ...unsupported] = healthy.workloads
assert(eligible.parity.every(({ pass, candidate }) => pass && candidate.backend === 'webgpu'))
assert.equal(eligible.parity.length, 4)
for (const sample of eligible.long) {
  for (const arm of ['preview', 'capture']) {
    assert.equal(sample.arms[arm].frames.length, spec.fps * longSeconds)
    assert(sample.arms[arm].frames.every(({ backend }) => backend === 'webgpu'))
  }
}
assert.equal(eligible.longSummary.preview.canvasRenderMs, undefined)
for (const entry of unsupported) {
  assert.equal(entry.capability.result, 'canvas-fallback')
  assert.equal(entry.fallback.candidate.backend, 'canvas')
  assert.equal(entry.fallback.pass, true)
  assert.equal(entry.longSummary.preview, undefined)
}
console.log('PASS: M4 benchmark backend checks, device loss and explicit Canvas fallback')

const { openGpu } = await import('./perf-gpu.mjs')
const noop = () => {}
globalThis.GPUBufferUsage = { UNIFORM: 1, COPY_DST: 2, VERTEX: 4, MAP_READ: 8 }
globalThis.GPUTextureUsage = { RENDER_ATTACHMENT: 1, COPY_SRC: 2 }
globalThis.GPUMapMode = { READ: 1 }

for (const format of ['bgra8unorm', 'rgba8unorm']) {
  const views = []
  const targets = []
  let msaaViews = 0
  let generation = 0
  let fences = 0
  const readbacks = []
  const device = {
    lost: new Promise(() => {}),
    addEventListener: noop,
    destroy: noop,
    queue: { writeBuffer: noop, submit: noop, async onSubmittedWorkDone() { fences++ } },
    createShaderModule: noop,
    async createRenderPipelineAsync() { return { getBindGroupLayout: noop } },
    createBindGroup: noop,
    createTexture: () => ({ destroy: noop, createView: () => ++msaaViews }),
    createBuffer({ size, usage }) {
      if (!(usage & GPUBufferUsage.MAP_READ)) return { size, destroy: noop }
      let mapped = false
      const bytes = new ArrayBuffer(size)
      const buffer = {
        bytes, destroyed: false,
        async mapAsync() { assert.equal(mapped, false); mapped = true },
        getMappedRange() { assert(mapped); return bytes },
        unmap() { mapped = false },
        destroy() { assert.equal(mapped, false); this.destroyed = true },
      }
      readbacks.push(buffer)
      return buffer
    },
    createCommandEncoder: () => ({
      beginRenderPass({ colorAttachments: [{ view, resolveTarget }] }) {
        views.push(view)
        targets.push(resolveTarget)
        return { setPipeline: noop, setBindGroup: noop, setVertexBuffer: noop, draw: noop, end: noop }
      },
      copyTextureToBuffer(_, { buffer, bytesPerRow }, [width, height]) {
        const source = new Uint8Array(buffer.bytes)
        source.fill(255)
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            source.set(format === 'bgra8unorm' ? [x, y, generation, 190] : [generation, y, x, 190],
              y * bytesPerRow + x * 4)
          }
        }
      },
      finish: noop,
    }),
  }
  globalThis.document.createElement = () => ({
    getContext: () => ({
      configure: noop, unconfigure: noop,
      getCurrentTexture: () => ({ createView: () => ++generation }),
    }),
    remove: noop,
  })
  globalThis.navigator.gpu = {
    getPreferredCanvasFormat: () => format,
    async requestAdapter() { return { features: new Set(), requestDevice: async () => device } },
  }

  const gpu = await openGpu(3, 2)
  const draw = (capture) => gpu.draw(new Float32Array(), [0, 0, 0, 0], { capture })
  const preview = await draw(false)
  assert.equal(preview.pixels, undefined)
  assert.equal(typeof preview.stats.queueWaitMs, 'number')
  assert.equal(readbacks.length, 0)
  const first = await draw(true)
  const second = await draw(true)
  assert.equal(readbacks.length, 1)
  assert.deepEqual([...first.pixels], [2, 0, 0, 190, 2, 0, 1, 190, 2, 0, 2, 190,
    2, 1, 0, 190, 2, 1, 1, 190, 2, 1, 2, 190])
  assert.deepEqual([...second.pixels.slice(0, 4)], [3, 0, 0, 190])
  gpu.resize(64, 2)
  assert(readbacks[0].destroyed)
  const aligned = await draw(true)
  assert.equal(aligned.pixels.length, 64 * 2 * 4)
  assert.deepEqual([...aligned.pixels.slice(-4)], [4, 1, 63, 190])
  assert.deepEqual(views, [1, 1, 1, 2])
  assert.deepEqual(targets, [1, 2, 3, 4])
  assert.equal(fences, 1)
  gpu.dispose()
  assert(readbacks[1].destroyed)
}
console.log('PASS: M4 GPU surface reuse and current-frame RGBA capture')
