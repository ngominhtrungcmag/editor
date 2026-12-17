// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, session } from 'electron'
import { createDevMediaAdapter } from './adapter-main.mjs'
import { longWav, mono } from './fixtures.mjs'
import { probeOracle } from './oracle.mjs'

const hash = (value) => createHash('sha256').update(value).digest('hex')

async function measure(adapter, request) {
  const start = performance.now()
  const result = await adapter.run(request)
  return { ms: performance.now() - start, backend: result.backend, sha256: request.operation === 'probe' ? hash(JSON.stringify(result.value)) : result.value }
}

function stats(samples, key) {
  const sorted = samples.map((sample) => sample[key].ms).sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return {
    p50: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    p99: sorted[Math.ceil(sorted.length * 0.99) - 1],
  }
}

export async function runElectron(scratch) {
  if (app.isPackaged || process.type !== 'browser' || process.env.NODE_ENV === 'production') {
    throw new Error('dev Electron main only')
  }
  app.setPath('userData', fileURLToPath(new URL('profile', scratch)))
  app.commandLine.appendSwitch('disable-background-networking')
  await app.whenReady()
  const page = new URL('index.html', scratch)
  const bundle = new URL('renderer.js', scratch)
  session.defaultSession.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: url !== page.href && url !== bundle.href })
  })
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  const previews = new Map([
    ['grab', 'globalThis.adapterPreviews.grab()'],
    ['filmstrip', 'globalThis.adapterPreviews.filmstrip()'],
    ['waveform', 'globalThis.adapterPreviews.waveform()'],
    ['thumbnail', 'globalThis.adapterPreviews.thumbnail()'],
  ])
  const long = longWav()
  const bindings = {
    long, probe: probeOracle, preview: (operation) => win.webContents.executeJavaScript(previews.get(operation)),
  }
  const candidate = createDevMediaAdapter(bindings)
  const baseline = createDevMediaAdapter({ ...bindings, host: null })

  async function pair(assetId, first) {
    const request = { operation: 'probe', assetId }
    const arms = { native: candidate, ts: baseline }
    const second = first === 'native' ? 'ts' : 'native'
    const result = { first, [first]: await measure(arms[first], request), [second]: await measure(arms[second], request) }
    assert.equal(result.native.backend, 'native')
    assert.equal(result.ts.backend, 'ts')
    assert.equal(result.native.sha256, result.ts.sha256)
    return result
  }

  try {
    candidate.setProject('adapter-fixture', 1)
    baseline.setProject('adapter-fixture', 1)
    await win.loadURL(page.href)
    const cold = await pair('short', 'native')
    const short = []
    const longSamples = []
    for (let index = 0; index < 23; index++) short.push(await pair('short', index % 2 ? 'ts' : 'native'))
    for (let index = 0; index < 3; index++) longSamples.push(await pair('long', index % 2 ? 'native' : 'ts'))
    const fallback = {}
    for (const operation of previews.keys()) {
      const request = { operation, assetId: operation === 'waveform' ? 'short' : 'video' }
      try {
        fallback[operation] = await measure(candidate, request)
        assert.equal(fallback[operation].backend, 'ts')
      } catch {
        fallback[operation] = { status: 'HOLD', reason: 'preview-failed' }
      }
    }
    const raw = short.slice(3)
    return {
      status: Object.values(fallback).some((result) => result.status === 'HOLD') ? 'HOLD' : 'PASS',
      versions: process.versions,
      inputs: {
        short: hash(mono), long: hash(long),
        video: await win.webContents.executeJavaScript('globalThis.adapterPreviews.videoInput()'),
      },
      cold,
      short: { warmups: short.slice(0, 3), raw, native: stats(raw, 'native'), ts: stats(raw, 'ts') },
      long: { raw: longSamples, native: stats(longSamples, 'native'), ts: stats(longSamples, 'ts') },
      fallback,
    }
  } finally {
    await Promise.all([candidate.close(), baseline.close()])
    if (!win.isDestroyed()) win.destroy()
  }
}
