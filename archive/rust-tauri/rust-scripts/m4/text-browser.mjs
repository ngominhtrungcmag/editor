// SPDX-License-Identifier: MPL-2.0
import regular from 'text-font-regular'
import italic from 'text-font-italic'
import { createPilot } from './gpu.mjs'
import { openTextFixture } from './text-fixtures.mjs'
import { createTextPilot, openTextGpu } from './text-gpu.mjs'

const require = (condition, detail) => { if (!condition) throw new Error(detail) }
const sha256 = async (pixels) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', pixels)),
  (byte) => byte.toString(16).padStart(2, '0')).join('')

function compare(fixture, canvas, atlas) {
  const { width, height, regions } = fixture
  require(atlas.length === canvas.length && canvas.length === width * height * 4, 'readback size')
  const bands = {}
  for (const { id, y, height } of regions) {
    const counts = {
      edge: 0, interior: 0, clear: 0, missing: 0, extra: 0, alphaMax: 0,
      edgeMax: 0, interiorMax: 0, clearMax: 0, boundaryInk: 0, peakAlpha: 0, warmPixels: 0, purplePixels: 0,
    }
    const sums = Array.from({ length: 4 }, () => [0, 0, 0, 0, 0])
    const length = width * height
    const offset = y * width * 4
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const i = offset + (row * width + col) * 4
        const alpha = canvas[i + 3]
        const actual = atlas[i + 3]
        const edge = alpha > 0 && (col === 0 || col === width - 1 || row === 0 || row === height - 1 ||
          [i - 4, i + 4, i - width * 4, i + width * 4].some((p) => Math.abs(canvas[p + 3] - alpha) > 3))
        const region = !alpha ? 'clear' : edge ? 'edge' : 'interior'
        counts[region]++
        counts.boundaryInk += Number(alpha > 0 && (row === 0 || row === height - 1 || col === 0 || col === width - 1))
        counts.peakAlpha = Math.max(counts.peakAlpha, alpha)
        const [r, g, b] = canvas.subarray(i, i + 3)
        counts.warmPixels += Number(r > g + 15 && r > b + 15)
        counts.purplePixels += Number(b > g + 15 && r > g + 5)
        counts.missing += Number(alpha > 2 && actual === 0)
        counts.extra += Number(alpha === 0 && actual > 0)
        counts.alphaMax = Math.max(counts.alphaMax, Math.abs(alpha - actual))
        for (let k = 0; k < 4; k++) {
          const a = canvas[i + k], b = atlas[i + k]
          const sum = sums[k]
          sum[0] += a; sum[1] += b; sum[2] += a * a; sum[3] += b * b; sum[4] += a * b
          counts[region + 'Max'] = Math.max(counts[region + 'Max'], Math.abs(a - b))
        }
      }
    }
    const c1 = (255 * 0.01) ** 2, c2 = (255 * 0.03) ** 2
    const ssim = sums.map(([x, y, xx, yy, xy]) => {
      x /= length
      y /= length
      return (2 * x * y + c1) * (2 * (xy / length - x * y) + c2) /
        ((x * x + y * y + c1) * (xx / length - x * x + yy / length - y * y + c2))
    })
    const fixtureInk = (!id.startsWith('emoji-fallback') || counts.warmPixels > 0) &&
      (!id.startsWith('mixed-style') || (counts.warmPixels > 0 && counts.purplePixels > 0 && counts.peakAlpha < 255))
    const pass = fixtureInk && counts.boundaryInk === 0 && counts.edge > 0 && counts.interior > 0 && counts.clear > 0 &&
      counts.missing === 0 && counts.extra === 0 && counts.alphaMax <= 2 &&
      counts.edgeMax <= 2 && counts.interiorMax <= 2 && counts.clearMax === 0 && Math.min(...ssim) >= 0.99
    bands[id] = { ...counts, ssim, pass }
  }
  return bands
}

function summarize(pairs) {
  return Object.fromEntries(['canvas', 'atlas'].map((arm) => {
    const ms = pairs.filter(({ warmup }) => !warmup).map((pair) => pair[arm].ms).sort((a, b) => a - b)
    const rank = (p) => ms[Math.ceil(ms.length * p) - 1]
    const middle = Math.floor(ms.length / 2)
    return [arm, { median: ms.length % 2 ? ms[middle] : (ms[middle - 1] + ms[middle]) / 2, p95: rank(0.95), p99: rank(0.99) }]
  }))
}

function layoutChecks(layout) {
  const wrapped = layout['wrapped-center-3']
  const right = layout['kerned-right-4']
  const ctx = new OffscreenCanvas(1, 1).getContext('2d')
  ctx.font = 'normal 400 32px "Inter", Inter'
  const automatic = ctx.measureText('AVATAR ').width
  ctx.fontKerning = 'none'
  const unkerned = ctx.measureText('AVATAR ').width
  require(automatic < unkerned && right[0].runs[0].chars === 'AVATAR ' &&
    Math.abs(right[0].runs[0].width - automatic) < 0.01, 'production default kerning not exercised')
  require(wrapped.length > 1 && wrapped[0].x > 0 && right.length === 2 && right[0].x > 0, 'wrap or alignment not exercised')
  require(Math.abs(wrapped[1].y - wrapped[0].height * 1.45) < 0.01, 'leading not exercised')
  ctx.font = 'normal 400 22px "Inter", Inter'
  const word = wrapped[0].runs[0]
  require(word.width > ctx.measureText(word.chars).width, 'letter spacing not exercised')
  require(layout['mixed-style-2'].flatMap(({ runs }) => runs).some(({ styles }) => styles > 0), 'styled range absent')
  return { automatic, unkerned, production: right[0].runs[0].width, wrappedLines: wrapped.length }
}

globalThis.runM4 = async () => {
  const evidence = {
    status: 'HOLD', runtime: navigator.userAgent, cold: {}, runs: {}, goldens: {}, fallback: {},
    workload: 'Static fixture nodes, rebuilt atlas per frame, CPU RGBA readback on both arms',
  }
  const fixtures = []
  const faces = [
    new FontFace('Inter', regular, { weight: '100 900' }),
    new FontFace('Inter', italic, { weight: '100 900', style: 'italic' }),
  ]
  let gpu
  try {
    const short = openTextFixture('short')
    fixtures.push(short)
    const pilot = createTextPilot(async () => {
      const start = performance.now()
      try {
        gpu = await openTextGpu()
        evidence.adapter = gpu.info
        return gpu
      } finally {
        evidence.cold.webgpuMs = performance.now() - start
      }
    })
    const loadStart = performance.now()
    const loading = Promise.all(faces.map((face) => face.load())).then(
      () => ({ loaded: true, ms: performance.now() - loadStart }),
      (error) => ({ loaded: false, error: error.message }),
    )
    const waiting = await pilot(short, false)
    require(waiting.arm === 'canvas' && waiting.reason === 'font-loading' && !gpu, 'font-loading fallback was bypassed')
    evidence.cold.preFontCanvasMs = waiting.stages.canvasMs
    evidence.fallback.loading = { equal: await sha256(waiting.pixels) === await sha256(short.canvas()), reason: waiting.reason,
      sha256: await sha256(waiting.pixels) }
    require(evidence.fallback.loading.equal, 'font-loading fallback frame differs')
    const fonts = await loading
    require(fonts.loaded, 'Local Inter load failed: ' + fonts.error)
    faces.forEach((face) => document.fonts.add(face))
    await document.fonts.ready
    evidence.cold.fontLoadMs = fonts.ms
    evidence.fonts = {
      loaded: faces.map(({ family, style, status }) => ({ family, style, status })),
      absentPrimary: [...document.fonts].every(({ family }) => family !== 'M4 Missing Family'),
      scriptFallback: 'Production Inter family fallback and host-dependent CJK/color emoji',
    }
    const coldCanvasStart = performance.now()
    const oraclePixels = short.canvas()
    evidence.cold.canvasMs = performance.now() - coldCanvasStart
    evidence.fonts.loadedFrameSha256 = await sha256(oraclePixels)
    evidence.fonts.changedAfterLoad = evidence.fallback.loading.sha256 !== evidence.fonts.loadedFrameSha256
    evidence.layout = layoutChecks(short.layout())

    const rust = createPilot({
      loadWasm: () => { throw new Error('text must reject before WASM initialization') },
      openGpu: () => { throw new Error('text must reject before GPU initialization') },
      fallback: () => short.canvas(),
    })
    const rejected = await rust(short.sceneIR())
    evidence.fallback.rustV1 = {
      reason: rejected.reason,
      equal: rejected.arm === 'canvas' && await sha256(rejected.pixels) === evidence.fonts.loadedFrameSha256,
    }
    require(rejected.reason === 'unsupported' && evidence.fallback.rustV1.equal, 'Rust v1 whole-scene fallback differs')

    const coldStart = performance.now()
    const cold = await pilot(short, true)
    evidence.cold.atlas = { ms: performance.now() - coldStart, ...cold.stages, arm: cold.arm, reason: cold.reason }
    require(cold.arm === 'atlas', cold.reason)
    const rotated = openTextFixture('rotated')
    fixtures.push(rotated)
    const unsupported = await pilot(rotated, true)
    const equal = await sha256(unsupported.pixels) === await sha256(rotated.canvas())
    evidence.fallback.rotated = { reason: unsupported.reason, equal }
    require(unsupported.arm === 'canvas' && unsupported.reason === 'unsupported' && equal, 'rotated whole-scene fallback differs')

    const long = openTextFixture('long')
    fixtures.push(long)
    for (const fixture of [short, long]) {
      const pairs = []
      evidence.runs[fixture.name] = { width: fixture.width, height: fixture.height, pairs }
      const canvas = fixture === short ? oraclePixels : fixture.canvas()
      const atlas = fixture === short ? cold : await pilot(fixture, true)
      require(atlas.arm === 'atlas', atlas.reason)
      const expected = { canvas: await sha256(canvas), atlas: await sha256(atlas.pixels) }
      const bands = compare(fixture, canvas, atlas.pixels)
      evidence.goldens[fixture.name] = { sha256: expected, bands }
      require(Object.values(bands).every(({ pass }) => pass), 'golden mismatch: ' + fixture.name)
      const count = fixture === short ? 20 : 3
      for (let pair = 0; pair < 3 + count; pair++) {
        const order = pair % 2 ? ['atlas', 'canvas'] : ['canvas', 'atlas']
        const row = { pair, order, warmup: pair < 3 }
        pairs.push(row)
        const pendingHashes = []
        for (const arm of order) {
          const start = performance.now()
          const frame = arm === 'canvas' ? { arm, pixels: fixture.canvas() } : await pilot(fixture, true)
          row[arm] = { ms: performance.now() - start, ...frame.stages }
          require(frame.arm === arm, frame.reason)
          pendingHashes.push([arm, frame.pixels])
        }
        for (const [arm, pixels] of pendingHashes) {
          row[arm].sha256 = await sha256(pixels)
          require(row[arm].sha256 === expected[arm], 'unstable frame: ' + fixture.name + '/' + arm)
        }
      }
      evidence.runs[fixture.name].summary = summarize(pairs)
    }
    gpu.destroy()
    await gpu.lost
    for (const fixture of [long, short]) {
      const lost = await pilot(fixture, true)
      const same = await sha256(lost.pixels) === evidence.goldens[fixture.name].sha256.canvas
      require(lost.arm === 'canvas' && lost.reason === 'device-lost' && same, 'device loss fallback differs')
    }
    evidence.fallback.deviceLost = { equal: true, reason: 'device-lost' }
    evidence.status = 'PASS'
  } catch (error) {
    evidence.error = error.stack ?? String(error)
  } finally {
    gpu?.destroy()
    for (const fixture of fixtures) fixture.dispose()
    for (const face of faces) document.fonts.delete(face)
  }
  return evidence
}
