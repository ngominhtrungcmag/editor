// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow, ipcMain, protocol, session } from 'electron'
import { stats } from './measure.mjs'

const origin = 'rfour://local'
const config = JSON.parse(readFileSync(join(__dirname, 'config.json')))
const fixture = join(__dirname, 'fixture')
const report = (event, data) => writeSync(1, 'R4 ' + JSON.stringify({ event, ...data }) + '\n')
const now = () => performance.timeOrigin + performance.now()
const mainEnteredAt = now()
const pollMs = 100
let stage = 'electron-ready'
let compilerPid

for (const [name, folder] of Object.entries({ home: 'home', userData: 'profile', sessionData: 'profile',
  temp: 'temp', crashDumps: 'temp', logs: 'temp' })) app.setPath(name, join(__dirname, folder))
app.enableSandbox()
for (const flag of ['disable-background-networking', 'disable-breakpad', 'enable-precise-memory-info', 'disable-renderer-backgrounding',
  'disable-backgrounding-occluded-windows']) {
  app.commandLine.appendSwitch(flag)
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
protocol.registerSchemesAsPrivileged([{ scheme: 'rfour', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

function processState() {
  const labels = { [process.pid]: 'Browser' }
  if (compilerPid) labels[compilerPid] = 'compiler'
  for (const { pid, type, name, serviceName } of app.getAppMetrics()) labels[pid] = serviceName || name || type
  report('process-state', { at: now(), stage, labels })
}

async function run() {
  const readyAt = now()
  const assets = new Map(config.files.map(({ path, id }) => [origin + '/asset/' + id, join(fixture, path)]))
  const documents = new Map([
    [origin + '/', ['text/html; charset=utf-8', '<!doctype html><body><script type="module" src="renderer.js"></script>']],
    [origin + '/renderer.js', ['text/javascript', readFileSync(join(__dirname, 'renderer.js'))]],
  ])
  const blocked = { externalRequests: 0, unknownLocalRequests: 0, rendererWarnings: 0, rendererErrors: 0 }
  const allowed = (url) => documents.has(url) || assets.has(url)
  protocol.handle('rfour', ({ url, method }) => {
    if (method !== 'GET' || !allowed(url)) return new Response(null, { status: 404 })
    const [type, body] = documents.get(url) ?? ['application/octet-stream', Readable.toWeb(createReadStream(assets.get(url)))]
    return new Response(body, { headers: {
      'Content-Type': type,
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'self'; img-src blob: data:; media-src blob:; font-src blob: data:; style-src 'unsafe-inline'; worker-src blob:",
    } })
  })
  session.defaultSession.webRequest.onBeforeRequest(({ url }, callback) => {
    const cancel = !allowed(url) && !url.startsWith('blob:' + origin + '/') && !url.startsWith('data:')
    if (cancel) blocked[url.startsWith(origin + '/') ? 'unknownLocalRequests' : 'externalRequests']++
    callback({ cancel })
  })
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true,
    nodeIntegration: false, backgroundThrottling: false, preload: join(__dirname, 'preload.cjs') } })
  const contents = window.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('console-message', ({ level, message }) => {
    if (process.env.R4_DIAGNOSTICS === '1' && level === 'error') console.error(message)
    if (level === 'warning') blocked.rendererWarnings++
    if (level === 'error') blocked.rendererErrors++
  })
  const evaluate = (code) => contents.executeJavaScript(`(async () => {
    try { return { value: await (${code}) } }
    catch (error) { return { failure: error?.name ?? 'Error', message: error?.message } }
  })()`).then(({ value, failure, message }) => {
    if (failure && process.env.R4_DIAGNOSTICS === '1') console.error(message)
    assert(!failure, `Renderer failed in ${stage} (${failure})`)
    return value
  })
  ipcMain.handle('r4:preview', ({ sender, senderFrame }, tool, bytes) => {
    assert(sender === contents && senderFrame?.routingId === contents.mainFrame.routingId && ['filmstrip', 'waveform'].includes(tool), 'Unexpected preview sender')
    assert(bytes instanceof Uint8Array && bytes.byteLength <= 64 * 1024 * 1024, 'Invalid IPC preview bytes')
    const start = now()
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    return { sha256, bytes: bytes.byteLength, hashMs: now() - start }
  })
  const measure = async (name, operation) => {
    stage = name
    processState()
    const start = now()
    const value = await operation()
    report('stage', { stage: name, start, ms: now() - start })
    return value
  }
  const control = createInterface({ input: process.stdin })
  const checkpoint = async (name, idleMs) => measure(name, async () => {
    const start = now()
    await delay(idleMs)
    const actualBeforeSnapshotMs = now() - start
    const renderer = await evaluate('r4Memory()')
    const memory = process.memoryUsage()
    const result = { stage: name, at: now(), idleTargetMs: idleMs, actualBeforeSnapshotMs, renderer, main: memory }
    const acknowledged = new Promise((resolve) => control.once('line', resolve))
    report('checkpoint', result)
    assert.equal(await acknowledged, name, 'Unexpected checkpoint acknowledgement')
    return result
  })

  processState()
  const sampling = setInterval(processState, pollMs)
  try {
    const loadedAt = await measure('startup.navigation', async () => {
      await window.loadURL(origin + '/')
      assert(await evaluate("typeof process === 'undefined' && crossOriginIsolated && typeof r4Cycle === 'function'"),
        'Renderer did not initialize with the sandbox and cross-origin isolation')
      return now()
    })
    report('startup', { launchToMainEntryMs: mainEnteredAt - config.launchAt, mainEntryToReadyMs: readyAt - mainEnteredAt,
      launchToRendererReadyMs: loadedAt - config.launchAt, electron: process.versions.electron, chrome: process.versions.chrome,
      node: process.versions.node, platform: process.platform, arch: process.arch })
    const compiled = await measure('compile', async () => {
      const child = spawn('/usr/bin/sandbox-exec', ['-f', join(__dirname, 'compiler.sb'), config.node,
        join(__dirname, 'compile.cjs')], { stdio: ['ignore', 'ignore', 'inherit'] })
      compilerPid = child.pid
      processState()
      try {
        const status = await new Promise((resolve, reject) => {
          child.once('error', reject)
          child.once('close', resolve)
        })
        assert.equal(status, 0, 'Staged project compiler failed')
        return JSON.parse(readFileSync(join(__dirname, 'compiled.json')))
      } finally {
        compilerPid = undefined
      }
    })
    const input = JSON.stringify({ ...compiled, files: config.files, media: config.media, height: config.height })
    await measure('renderer.configure', () => evaluate(`r4Configure(${input})`))
    const cold = await measure('cold-workload', () => evaluate('r4Cycle("cold")'))
    assert.equal(cold.sourceErrors, 0, 'Cold workload contains source errors')
    report('cold', cold)
    const parity = Object.fromEntries(Object.entries(cold.handlers).map(([tool, runs]) => [tool, runs[0].parity]))
    for (const [tool, runs] of Object.entries(cold.handlers)) {
      for (const { parity: sample } of runs) assert.deepEqual(sample, parity[tool], 'Warmup preview mismatch')
    }
    const stages = {}
    const add = (name, value) => (stages[name] ??= []).push(value)
    const base = await checkpoint('pre-cycle-idle', 1000)
    for (let i = 1; i <= 20; i++) {
      const cycle = await measure(`cycle.${i}`, () => evaluate(`r4Cycle(${i})`))
      assert.equal(cycle.sourceErrors, 0, `Cycle ${i} contains source errors`)
      for (const [tool, [sample]] of Object.entries(cycle.handlers)) {
        assert.deepEqual(sample.parity, parity[tool], 'Preview hash or metadata changed during replay')
        add(tool, sample.handlerMs)
        add(`${tool}.ipcRoundTrip`, sample.ipcRoundTripMs)
        for (const [name, { totalMs }] of Object.entries(sample.probes.stages)) add(`${tool}.${name}`, totalMs)
      }
      assert.deepEqual(cycle.scenes, cold.scenes, 'Mounted scene dimensions changed')
      for (const { name, ms } of cycle.spans) add(name, ms)
      for (const { ms } of cycle.native.seeks) add('native.seekToPresentedFrame', ms)
      for (const ms of cycle.native.callbackIntervalsMs) add('native.callbackInterval', ms)
      for (const ms of cycle.native.mediaIntervalsMs) add('native.mediaInterval', ms)
      for (const ms of cycle.runtime.frameIntervalsMs) add('runtime.callbackInterval', ms)
      for (const ms of cycle.runtime.renderMs) add('runtime.tickThroughRender', ms)
      for (const ms of cycle.native.decoderProcessingMs) if (ms !== null) add('native.decoderProcessing', ms)
      for (const [scope, probes] of [['runtime', cycle.runtime.probes], ['media', cycle.mediaProbes]]) {
        for (const [name, { totalMs }] of Object.entries(probes.stages)) add(`${scope}.${name}`, totalMs)
      }
      add('native.droppedFrames', cycle.native.droppedFrames)
      add('runtime.skippedTimelineFrames', cycle.runtime.skippedTimelineFrames)
      report('cycle', { index: i, ...cycle })
      const idle = await checkpoint(`cycle.${i}.idle`, 1000)
      report('residual', { index: i, rendererHeapDeltaBytes: idle.renderer.usedJSHeapBytes === null || base.renderer.usedJSHeapBytes === null
        ? null : idle.renderer.usedJSHeapBytes - base.renderer.usedJSHeapBytes })
    }
    await checkpoint('final-idle', 5000)
    report('summary', { cycles: 20, handlerWarmups: 2, handlerSamplesPerTool: 20, parity, blocked,
      stages: Object.fromEntries(Object.entries(stages).map(([name, values]) => [name, stats(values)])),
      processSampling: { intervalTargetMs: pollMs, gateEligible: false, reason: 'Polling can miss short-lived or reparented processes' } })
  } finally {
    clearInterval(sampling)
    control.close()
    ipcMain.removeHandler('r4:preview')
    window.destroy()
  }
}

app.whenReady().then(run).then(() => app.exit(0), (error) => {
  if (process.env.R4_DIAGNOSTICS === '1') console.error(error)
  report('failure', { stage, reason: 'Electron benchmark stage failed' })
  app.exit(1)
})
