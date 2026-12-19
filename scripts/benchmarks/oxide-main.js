// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, protocol, session } from 'electron'
import { compileProject, resolveProject } from '../../apps/desktop/src/projects'
import { longWav, mono } from '../rust/m3/fixtures.mjs'

const origin = 'oxide://trial'
const profile = join(__dirname, 'profile')
mkdirSync(profile)
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.commandLine.appendSwitch('disable-background-networking')
protocol.registerSchemesAsPrivileged([{ scheme: 'oxide', privileges: {
  standard: true, secure: true, supportFetchAPI: true,
} }])

async function compareLongWaveform(window, resources) {
  const wav = longWav()
  const duration = (wav.length - 44) / wav.readUInt32LE(28)
  const path = join(__dirname, 'fixture/long.wav')
  writeFileSync(path, wav)
  const { createStreamHost } = await import(pathToFileURL(join(__dirname, 'scripts/rust/m3/stream-host.mjs')).href)
  const host = createStreamHost({ cache: false })
  host.setProject('oxide-trial', 1)
  const file = await open(path, 'r')
  let nativeHostMs
  let nativeSilences
  resources.set(origin + '/long.wav', ['audio/wav', wav])
  resources.set(origin + '/long-peaks', async (request) => {
    const peaksPerSecond = Number(request.headers.get('x-peaks-per-second'))
    if (request.method !== 'POST' || !Number.isInteger(peaksPerSecond) || peaksPerSecond < 1 || peaksPerSecond > 1000) {
      return new Response(null, { status: 400 })
    }
    const start = performance.now()
    try {
      const { peaks, silences } = await host.run({ file, peaksPerSecond, range: [0, duration] })
      nativeHostMs = performance.now() - start
      nativeSilences = silences
      return new Response(peaks, { headers: { 'Content-Type': 'application/octet-stream' } })
    } catch (error) {
      console.error(error)
      return new Response(null, { status: 500 })
    }
  })
  try {
    const { typescript, rust, peaksIpcMs, wasm } = await window.webContents.executeJavaScript(
      `oxideCompareLongWaveform(${duration}, ${wav.readUInt32LE(24)}).catch(e => { throw Error(e.stack) })`,
    )
    assert(Number.isFinite(nativeHostMs) && Number.isFinite(peaksIpcMs), 'Rust waveform sampler did not run')
    assert.equal(rust.pngSha256, typescript.pngSha256, 'Long waveform PNG digest differs')
    assert(typescript.silences.length > 0, 'Expected silence ranges in long waveform')
    assert.deepEqual(rust.silences, typescript.silences)
    assert.deepEqual(nativeSilences, typescript.silences)
    console.log(JSON.stringify({ waveform: 'long', bytes: wav.length, duration, pngSha256: typescript.pngSha256,
      silences: typescript.silences, typescriptMs: typescript.ms, rustMs: rust.ms, nativeHostMs, peaksIpcMs }))
    if (OXIDE_WAVEFORM_WASM) {
      const sampleRate = wav.readUInt32LE(24)
      const frames = (wav.length - 44) / wav.readUInt16LE(32)
      assert.deepEqual(wasm?.map(({ waveform }) => waveform), ['short', 'long'])
      for (const { waveform, end, pairs } of wasm) {
        assert.equal(pairs.length, 7, `${waveform}: expected a warmup and six measured pairs`)
        for (const [index, { first, typescript, wasm }] of pairs.entries()) {
          const label = `${waveform} waveform ${index === 0 ? 'warmup' : `pair ${index}`}`
          assert.equal(first, index % 2 === 0 ? 'wasm' : 'typescript', `${label}: unexpected backend order`)
          assert([typescript.ms, wasm.ms].every((ms) => Number.isFinite(ms) && ms >= 0), `${label}: invalid timing`)
          assert(wasm.reducedBlocks > 0, `${label}: Wasm did not reduce PCM blocks`)
          if (waveform === 'long') {
            assert(wasm.reducedBlocks > 1, `${label}: expected multiple decoded blocks`)
            assert.equal(wasm.reducedFrames, frames, `${label}: Wasm did not reduce all PCM frames`)
          } else {
            // The decoder yields whole blocks even if the final block crosses the range end.
            assert(wasm.reducedFrames >= end * sampleRate && wasm.reducedFrames < frames,
              `${label}: Wasm did not reduce the short PCM range`)
          }
          assert.equal(wasm.scanCalls, 1, `${label}: expected one successful Wasm silence scan`)
          assert(typescript.silences.length > 0, `${label}: expected silence intervals`)
          assert.equal(wasm.scannedSpans, typescript.silences.length, `${label}: Wasm silence span count differs`)
          assert.equal(wasm.pngSha256, typescript.pngSha256, `${label}: PNG digest differs`)
          assert.deepEqual(wasm.silences, typescript.silences, `${label}: silence intervals differ`)
        }
        const samples = pairs.slice(1).map(({ first, typescript, wasm }) => ({ first, typescriptMs: typescript.ms, wasmMs: wasm.ms }))
        const median = (key) => {
          const sorted = samples.map((sample) => sample[key]).sort((a, b) => a - b)
          return (sorted[2] + sorted[3]) / 2
        }
        const { pngSha256, silences, reducedBlocks, reducedFrames, scanCalls, scannedSpans } = pairs[1].wasm
        console.log(JSON.stringify({ waveform, backend: 'wasm', end, pngSha256, silences,
          reducedBlocks, reducedFrames, scanCalls, scannedSpans, samples,
          medianMs: { typescript: median('typescriptMs'), wasm: median('wasmMs') } }))
      }
    }
  } finally {
    resources.delete(origin + '/long-peaks')
    resources.delete(origin + '/long.wav')
    await host.cancel()
    await file.close()
  }
}

app.whenReady().then(async () => {
  const headers = {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-eval' blob:; connect-src 'self'",
  }
  const resources = new Map([
    [origin + '/', ['text/html', '<!doctype html><body><script type="module" src="renderer.js"></script>']],
    [origin + '/renderer.js', ['text/javascript', readFileSync(join(__dirname, 'renderer.js'))]],
    [origin + '/short.wav', ['audio/wav', mono]],
  ])
  protocol.handle('oxide', (request) => {
    const resource = resources.get(request.url)
    if (!resource) return new Response(null, { status: 404 })
    if (typeof resource === 'function') return resource(request)
    const [type, body] = resource
    return new Response(body, { headers: { ...headers, 'Content-Type': type } })
  })
  session.defaultSession.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: !resources.has(url) && !url.startsWith('blob:' + origin + '/') })
  })
  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  try {
    await window.loadURL(origin + '/')
    const fixture = join(__dirname, 'fixture')
    for (const resolution of [1080, 2160]) {
      const start = performance.now()
      let samples = 0
      let peak = {}
      const sample = () => {
        const processes = app.getAppMetrics().map(({ type, pid, memory }) => ({ type, pid, rssKiB: memory.workingSetSize }))
        const totalKiB = processes.reduce((sum, p) => sum + p.rssKiB, 0)
        if (totalKiB > (peak.totalKiB ?? 0)) peak = { totalKiB, processes }
        samples++
      }
      sample()
      const timer = setInterval(sample, 25)
      try {
        assert(await resolveProject(fixture))
        const openedAt = performance.now()
        const compiled = await compileProject(fixture)
        assert(compiled.ok, compiled.error)
        const compiledAt = performance.now()
        const result = await window.webContents.executeJavaScript(
          `oxideEncode(${JSON.stringify(compiled.code)}, ${resolution}).catch(e => { throw Error(e.stack) })`,
        )
        const wallOpenThroughRenderReturnMs = performance.now() - start
        sample()
        assert(resolution === 2160 || !result.skip, '1080p AVC is required')
        clearInterval(timer)
        const validation = result.skip ? undefined : await window.webContents.executeJavaScript(
          `oxideValidate(${JSON.stringify(result)}).catch(e => { throw Error(e.stack) })`,
        )
        console.log(JSON.stringify({ resolution, ...result, ...validation,
          wallOpenThroughRenderReturnMs: result.skip ? undefined : wallOpenThroughRenderReturnMs,
          openMs: openedAt - start, compileMs: compiledAt - openedAt, rss: { intervalMs: 25, samples, ...peak } }))
      } finally {
        clearInterval(timer)
      }
    }
    console.log(JSON.stringify({ waveform: await window.webContents.executeJavaScript(
      'oxideWaveform().catch(e => { throw Error(e.stack) })',
    ), electron: process.versions.electron, chrome: process.versions.chrome, arch: process.arch }))
    await compareLongWaveform(window, resources)
  } finally {
    window.destroy()
  }
}).then(() => app.exit(0), (error) => {
  console.error(error)
  app.exit(1)
})
