// SPDX-License-Identifier: MPL-2.0
import init, { abi_version, tessellate } from 'm4-wasm'
import bytes from 'm4-wasm-bytes'
import { encodeScene, UnsupportedScene } from './scene.mjs'
import { openGpu } from './perf-gpu.mjs'
import { background, openStage } from './perf-stage.mjs'
import { armOrder, canvasArms, gpuArms, longSamples, longSeconds, shortSamples, stats, warmups, workloads } from './perf-model.mjs'

const now = () => performance.now()
const absolute = () => performance.timeOrigin + now()
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const transparent = [0, 0, 0, 0]
const hash = async (data) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
  (byte) => byte.toString(16).padStart(2, '0')).join('')
const message = (error) => error instanceof Error ? error.message : String(error)

function premultiply(pixels) {
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3]
    if (alpha === 255) continue
    for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(pixels[i + c] * alpha / 255)
  }
  return pixels
}

async function compare(canvas, gpu, width) {
  if (canvas.length !== gpu.length) throw new Error('readback dimensions differ')
  const regions = { edge: { pixels: 0, max: 0 }, interior: { pixels: 0, max: 0 }, clear: { pixels: 0, max: 0 } }
  let missing = 0
  let alphaMax = 0
  const sums = Array.from({ length: 4 }, () => [0, 0, 0, 0, 0])
  const differs = (a, b) => canvas[a] !== canvas[b] || canvas[a + 1] !== canvas[b + 1] ||
    canvas[a + 2] !== canvas[b + 2] || canvas[a + 3] !== canvas[b + 3]
  const stride = width * 4
  for (let i = 0; i < canvas.length; i += 4) {
    const alpha = canvas[i + 3]
    const x = i % stride
    const edge = (x > 0 && differs(i, i - 4)) || (x + 4 < stride && differs(i, i + 4)) ||
      (i >= stride && differs(i, i - stride)) || (i + stride < canvas.length && differs(i, i + stride))
    const region = edge ? regions.edge : alpha ? regions.interior : regions.clear
    region.pixels++
    for (let c = 0; c < 4; c++) {
      const a = canvas[i + c], b = gpu[i + c], sum = sums[c]
      sum[0] += a; sum[1] += b; sum[2] += a * a; sum[3] += b * b; sum[4] += a * b
      region.max = Math.max(region.max, Math.abs(a - b))
    }
    if (alpha && !gpu[i + 3]) missing++
    alphaMax = Math.max(alphaMax, Math.abs(alpha - gpu[i + 3]))
  }
  const n = canvas.length / 4
  const c1 = (255 * 0.01) ** 2
  const c2 = (255 * 0.03) ** 2
  const ssim = sums.map(([a, b, aa, bb, ab]) => {
    const x = a / n, y = b / n
    return (2 * x * y + c1) * (2 * (ab / n - x * y) + c2) /
      ((x * x + y * y + c1) * (aa / n - x * x + bb / n - y * y + c2))
  })
  return {
    canvasSha256: await hash(canvas), gpuSha256: await hash(gpu), ssim, regions, alphaMax, missing,
    pass: missing === 0 && alphaMax === 0 && regions.edge.pixels > 0 && regions.interior.pixels > 0 &&
      Math.min(...ssim) >= 0.99 && Object.values(regions).every(({ max }) => max === 0),
  }
}

function rejection(scene) {
  try {
    encodeScene(scene)
    return null
  } catch (error) {
    if (!(error instanceof UnsupportedScene)) throw error
    return error.message
  }
}

function relative(candidate, baseline) {
  return baseline > 0 ? candidate / baseline - 1 : null
}

function summarize(values) {
  const names = new Set(values.flatMap((value) => Object.keys(value)))
  return Object.fromEntries([...names].map((name) =>
    [name, stats(values.map((value) => value[name]).filter(Number.isFinite))]))
}

globalThis.runPerf = async (subset) => {
  const result = {
    status: 'HOLD', cold: {}, workloads: [], devicePixelRatio, runtime: navigator.userAgent,
    gates: { mandatoryParity: 1, minSsim: 0.99, adapterGain: 0.2, workflowGain: 0.1, maxP95Regression: 0.05 },
    method: {
      warmups, shortSamples, longSamples, longSeconds,
      latency: 'Synthetic playhead request to next animation callback after frame completion. Compositor proxy.',
      drops: 'Expired slots on the refresh-driven target cadence, with one outstanding frame.',
      preview: 'Displayed WebGPU canvas with a queue fence. Pixel and timestamp reads are separate diagnostics.',
      capture: 'Premultiplied raw RGBA; excludes encoding and storage.',
      canvas: 'Production runtime playback, motion, transform and render systems; excludes editor HUD and panels.',
      memory: 'WASM committed linear bytes, Electron process samples, no device VRAM counter.',
    },
  }
  let memory
  let stage
  let gpu
  let shown
  const show = (canvas) => {
    if (shown !== canvas) {
      document.body.replaceChildren(canvas)
      shown = canvas
    }
  }

  async function frame(arm, target, sceneIndex, { rejected, readPreview, timestamp } = {}) {
    const start = now()
    const capture = arm.endsWith('capture')
    const wantsGpu = !arm.startsWith('canvas')
    const fallbackReason = wantsGpu ? rejected || (gpu ? gpu.failure() : 'gpu-unavailable') : undefined
    const useGpu = wantsGpu && !fallbackReason
    stage.update(sceneIndex, target, capture)
    show(useGpu ? gpu.canvas : stage.canvas)
    const updated = now()
    const stages = { runtimeUpdateMs: updated - start }
    let pixels
    if (useGpu) {
      const scene = stage.snapshot()
      const snapshot = now()
      const encoded = encodeScene(scene)
      const validated = now()
      const vertices = tessellate(encoded.input)
      const tessellated = now()
      Object.assign(stages, {
        snapshotMs: snapshot - updated, encodeMs: validated - snapshot,
        tessellateMs: tessellated - validated, vertexBytes: vertices.byteLength,
      })
      const draw = await gpu.draw(vertices, capture ? transparent : background, { capture: capture || readPreview, timestamp })
      Object.assign(stages, draw.stats)
      pixels = draw.pixels
    } else {
      stage.render()
      const rendered = now()
      stages.canvasRenderMs = rendered - updated
      if (capture || readPreview) {
        pixels = premultiply(stage.read())
        stages.canvasReadbackMs = now() - rendered
      }
    }
    stages.totalMs = now() - start
    stages.wasmBytes = memory?.buffer.byteLength ?? 0
    return { backend: useGpu ? 'webgpu' : 'canvas', fallbackReason, stages, pixels }
  }

  async function checkedFrame(raw, phase, arm, target, sceneIndex, options = {}) {
    const expected = options.expectedBackend ?? (arm.startsWith('canvas') ? 'canvas' : 'webgpu')
    raw.startedAt = absolute()
    try {
      const { backend, fallbackReason, stages, pixels } = await frame(arm, target, sceneIndex, options)
      raw.backend = backend
      if (fallbackReason) raw.fallbackReason = fallbackReason
      Object.assign(raw, phase === 'long' ? stages : { stages })
      if (backend !== expected) {
        throw new Error(`expected ${expected}, got ${backend}${fallbackReason ? ` (${fallbackReason})` : ''}`)
      }
      return pixels
    } catch (error) {
      raw.invalid = true
      raw.error = `${phase} ${arm}: ${message(error)}`
      throw new Error(raw.error)
    } finally {
      raw.endedAt = absolute()
    }
  }

  async function runLong(run, arm, spec, index) {
    const budget = 1000 / spec.fps
    const slots = spec.fps * longSeconds
    const frames = run.frames = []
    run.startedAt = absolute()
    run.slots = slots
    const start = await nextFrame()
    let stamp = start
    let previous = -1
    while (previous < slots - 1) {
      const slot = Math.floor((stamp - start + 1) / budget)
      if (slot >= slots) break
      if (slot > previous) {
        const input = now()
        const raw = { slot }
        frames.push(raw)
        await checkedFrame(raw, 'long', arm, slot, (index + Number(slot >= slots / 2)) % 2)
        stamp = await nextFrame()
        raw.inputToNextRafMs = now() - input
        previous = slot
      } else {
        stamp = await nextFrame()
      }
    }
    if (!frames.length) throw new Error(`long ${arm}: no rendered frames`)
    run.endedAt = absolute()
    run.dropped = slots - frames.length
    run.summary = summarize(frames.map(longTiming))
  }

  function longTiming({ slot, backend, startedAt, endedAt, ...timing }) {
    return timing
  }

  try {
    for (const spec of workloads(subset)) {
      const entry = { spec, short: [], long: [], parity: [] }
      result.workloads.push(entry)
      const start = now()
      stage = openStage(spec, 0)
      entry.mountMs = now() - start
      try {
        const cold = entry.cold = { startedAt: absolute(), frames: {} }
        await checkedFrame(cold.frames.canvas = {}, 'cold', 'canvas', 0, 0)
        await checkedFrame(cold.frames['canvas-capture'] = {}, 'cold', 'canvas-capture', 0, 0)
        cold.canvas = cold.frames.canvas.stages
        cold.canvasCapture = cold.frames['canvas-capture'].stages

        // Capability is invariant for these generated projects. Time the selected path.
        const rejected = rejection(stage.snapshot())
        const expected = spec.width > 1024 ? 'width' : spec.mixed ? 'capabilities' :
          spec.nodes > 128 ? 'node id or count' : null
        if (rejected !== expected) throw new Error(`Unexpected capability result: ${rejected}, expected ${expected}`)
        const reasons = []
        if (spec.width > 1024 || spec.height > 1024) reasons.push('dimensions')
        if (spec.nodes > 128) reasons.push('node-count')
        if (spec.mixed) reasons.push('gradient', 'texture')
        entry.capability = { rejection: rejected, excluded: reasons, result: rejected ? 'canvas-fallback' : 'eligible' }

        if (!rejected && !result.gpuUnavailable) {
          if (!memory) {
            const startWasm = now()
            try {
              const instance = await init({ module_or_path: bytes })
              if (abi_version() !== 1) throw new Error('Unexpected WASM ABI')
              memory = instance.memory
            } catch (error) {
              result.gpuUnavailable = message(error)
            } finally {
              result.cold.wasmInitMs = now() - startWasm
            }
          }
          if (memory) {
            const startGpu = now()
            try {
              gpu = await openGpu(spec.width, spec.height)
              result.adapter ??= gpu.info
            } catch (error) {
              result.gpuUnavailable = message(error)
            } finally {
              cold.gpuSetupMs = now() - startGpu
            }
          }
        }
        if (gpu) {
          await checkedFrame(cold.frames.preview = {}, 'cold', 'preview', 0, 0)
          await checkedFrame(cold.frames.capture = {}, 'cold', 'capture', 0, 0)
          cold.preview = cold.frames.preview.stages
          cold.capture = cold.frames.capture.stages
        }
        cold.endedAt = absolute()

        if (rejected) {
          const fallback = entry.fallback = { candidate: {}, reference: {} }
          const candidate = await checkedFrame(fallback.candidate, 'fallback', 'capture', 0, 0,
            { rejected, expectedBackend: 'canvas' })
          const canvas = await checkedFrame(fallback.reference, 'fallback', 'canvas-capture', 0, 0)
          fallback.fallbackHash = await hash(candidate)
          fallback.canvasHash = await hash(canvas)
          fallback.pass = fallback.fallbackHash === fallback.canvasHash
          if (!fallback.pass) throw new Error('Whole-scene Canvas fallback differs')
        }

        const arms = gpu ? gpuArms : canvasArms
        for (let i = 0; i < warmups + shortSamples; i++) {
          const order = armOrder(arms, i)
          const sample = { index: i, warmup: i < warmups, order, arms: {} }
          entry.short.push(sample)
          for (const arm of order) {
            await checkedFrame(sample.arms[arm] = {}, sample.warmup ? 'warmup' : 'short', arm, i, i % 2)
          }
        }
        for (let i = 0; i < longSamples; i++) {
          const order = armOrder(arms, i)
          const sample = { index: i, order, arms: {} }
          entry.long.push(sample)
          for (const arm of order) await runLong(sample.arms[arm] = {}, arm, spec, i)
        }
        if (gpu) {
          for (const sceneIndex of [0, 1]) {
            const playhead = sceneIndex * spec.fps
            for (const [canvasArm, gpuArm] of [['canvas', 'preview'], ['canvas-capture', 'capture']]) {
              const sample = { sceneIndex, playhead, arm: gpuArm, pass: false, reference: {}, candidate: {} }
              entry.parity.push(sample)
              const canvas = await checkedFrame(sample.reference, 'parity', canvasArm, playhead, sceneIndex,
                { readPreview: true })
              const candidate = await checkedFrame(sample.candidate, 'parity', gpuArm, playhead, sceneIndex,
                { readPreview: true })
              Object.assign(sample, await compare(canvas, candidate, spec.width))
            }
          }
          entry.timestampProbe = null
          if (gpu.info.timestamps) {
            const probe = entry.timestampFrame = {}
            await checkedFrame(probe, 'timestamp', 'preview', 0, 0, { timestamp: true })
            entry.timestampProbe = probe.stages.gpuPassNs
          }
        }
        entry.summary = Object.fromEntries(arms.map((arm) => [arm,
          summarize(entry.short.filter((s) => !s.warmup).map((s) => s.arms[arm].stages))]))
        entry.longSummary = Object.fromEntries(arms.map((arm) => {
          const runs = entry.long.map((sample) => sample.arms[arm])
          const stages = runs.flatMap((run) => run.frames).map(longTiming)
          return [arm, { dropped: stats(runs.map((run) => run.dropped)), ...summarize(stages) }]
        }))
        if (gpu) {
          const adapterCanvas = entry.summary['canvas-capture'].totalMs
          const adapterGpu = entry.summary.capture.totalMs
          const workflowCanvas = entry.longSummary.canvas.inputToNextRafMs
          const workflowGpu = entry.longSummary.preview.inputToNextRafMs
          const adapterChange = relative(adapterGpu.p50, adapterCanvas.p50)
          const workflowChange = relative(workflowGpu.p50, workflowCanvas.p50)
          const comparison = entry.comparison = {
            captureMedianGain: adapterChange === null ? null : -adapterChange,
            captureP95Regression: relative(adapterGpu.p95, adapterCanvas.p95),
            previewMedianLatencyGain: workflowChange === null ? null : -workflowChange,
            previewP95LatencyRegression: relative(workflowGpu.p95, workflowCanvas.p95),
          }
          const { adapterGain, workflowGain, maxP95Regression } = result.gates
          entry.gates = {
            parity: entry.parity.every(({ pass }) => pass),
            adapter: comparison.captureMedianGain !== null && comparison.captureMedianGain >= adapterGain,
            workflow: comparison.previewMedianLatencyGain !== null && comparison.previewMedianLatencyGain >= workflowGain,
            tail: [comparison.captureP95Regression, comparison.previewP95LatencyRegression]
              .every((value) => value !== null && value <= maxP95Regression),
          }
        }
      } catch (error) {
        entry.invalid = true
        throw error
      } finally {
        const disposeStart = now()
        gpu?.dispose()
        gpu = undefined
        stage.dispose()
        stage = undefined
        shown = undefined
        entry.disposeMs = now() - disposeStart
      }
    }

    if (!result.gpuUnavailable) {
      const spec = workloads(true)[0]
      const events = result.lifecycle = { frames: {} }
      const frames = events.frames
      stage = openStage(spec, 0)
      gpu = await openGpu(spec.width, spec.height)
      const before = await checkedFrame(frames.before = {}, 'lifecycle baseline', 'capture', 0, 0)
      let start = now()
      stage.resize(spec.width - 32, spec.height - 16)
      gpu.resize(spec.width - 32, spec.height - 16)
      const resized = await checkedFrame(frames.resized = {}, 'lifecycle resize', 'capture', 0, 0)
      const resizedCanvas = await checkedFrame(frames.resizedCanvas = {}, 'lifecycle resize', 'canvas-capture', 0, 0)
      events.resize = { ms: now() - start, parity: await compare(resizedCanvas, resized, spec.width - 32) }
      start = now()
      gpu.lose()
      const loss = await gpu.lost
      const fallback = await checkedFrame(frames.fallback = {}, 'lifecycle device loss', 'capture', 0, 0,
        { expectedBackend: 'canvas' })
      events.deviceLoss = {
        ms: now() - start, reason: loss.reason,
        pass: await hash(fallback) === await hash(resizedCanvas),
      }
      start = now()
      gpu.dispose()
      stage.resize(spec.width, spec.height)
      gpu = undefined
      gpu = await openGpu(spec.width, spec.height)
      const reset = await checkedFrame(frames.reset = {}, 'lifecycle reset', 'capture', 0, 0)
      events.reset = { ms: now() - start, pass: await hash(reset) === await hash(before) }
      start = now()
      stage.dispose()
      stage = undefined
      stage = openStage(spec, 1)
      const switched = await checkedFrame(frames.switched = {}, 'lifecycle project switch', 'capture', 0, 1)
      const switchedCanvas = await checkedFrame(frames.switchedCanvas = {}, 'lifecycle project switch', 'canvas-capture', 0, 1)
      const reference = await compare(switchedCanvas, switched, spec.width)
      events.projectSwitch = { ms: now() - start, parity: reference, pass: reference.pass &&
        reference.gpuSha256 !== await hash(before) }
      start = now()
      const surfaces = [stage.canvas, gpu.canvas]
      stage.dispose()
      stage = undefined
      gpu.dispose()
      gpu = undefined
      events.dispose = { ms: now() - start, pass: surfaces.every((canvas) => !canvas.isConnected && canvas.width === 0) }
      if (!events.resize.parity.pass || !events.deviceLoss.pass || !events.reset.pass ||
        !events.projectSwitch.pass || !events.dispose.pass) throw new Error('Lifecycle check failed')
      if (result.workloads.some(({ gates }) => gates && !gates.parity)) {
        throw new Error('Visual parity failed on one or more workloads')
      } else {
        result.status = 'COMPLETE'
      }
    }
  } catch (error) {
    result.invalid = true
    result.error = message(error)
  } finally {
    gpu?.dispose()
    stage?.dispose()
  }
  return result
}
