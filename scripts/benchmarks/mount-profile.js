// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { app, BrowserWindow } from 'electron'
import { compileProject } from '../../apps/desktop/src/projects'

const rssKiB = () => app.getAppMetrics().map(({ pid, type, memory }) => [pid, type, memory.workingSetSize])
const render = (win, method, ...args) => win.webContents.executeJavaScript(
  'Promise.resolve().then(() => ' + method + '(' +
    args.map((arg) => JSON.stringify(arg) ?? 'undefined').join(',') + ')).catch(e=>{throw Error(e.stack)})',
)

export async function profileMount(baseline, fixtures) {
  const open = async (name) => {
    const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } })
    await win.loadFile(__dirname + '/' + name + '.html')
    return win
  }
  const normal = await open('index')
  const counts = await open('counts')
  const counters = {}
  const instances = new Map()
  for (const { source, asset, manifest: { count, layout } } of fixtures) {
    const name = layout ? layout + '-' + count : String(count)
    const dir = __dirname + '/' + name
    mkdirSync(dir)
    writeFileSync(dir + '/index.tsx', source)
    writeFileSync(dir + '/dot.svg', asset)
    const result = await compileProject(dir)
    assert(result.ok, result.error)
    instances.set(name, { code: result.code, asset, count })
    await render(counts, 'profileStep', 'create')
    const mountMs = await render(counts, 'profileStep', 'mount', result.code, true)
    const { ms: disposeMs, measurements } = await render(counts, 'profileStep', 'dispose')
    await render(counts, 'profileStep', 'destroy')
    assert(measurements.mount.counts.indexSets >= count)
    assert(measurements.mount.counts.cacheRebuilds >= count)
    assert(measurements.mount.spans.render > 0 && measurements.dispose.spans['document.dispose'] > 0)
    counters[name] = { mountMs, disposeMs, ...measurements }
    console.error('counters', name)
  }
  counts.destroy()

  const { code } = instances.get('1000')
  const cdp = normal.webContents.debugger
  cdp.attach('1.3')
  const send = (method, params) => cdp.sendCommand(method, params)
  const step = (...args) => render(normal, 'profileStep', ...args)
  await step('create')
  await step('mount', code)
  await step('dispose')

  await send('Profiler.enable')
  await send('Profiler.setSamplingInterval', { interval: 1000 })
  await send('Profiler.start')
  const cpuMountMs = await step('mount', code)
  const { profile: cpu } = await send('Profiler.stop')
  assert(cpu.samples.length > 0)
  const map = new SourceMap(JSON.parse(readFileSync(__dirname + '/renderer.js.map')))
  const locations = {}
  for (const { id, callFrame } of cpu.nodes) {
    if (!callFrame.url.endsWith('/renderer.js') || callFrame.lineNumber < 0) continue
    const { originalSource, originalLine, name } = map.findEntry(callFrame.lineNumber, callFrame.columnNumber)
    if (originalSource) locations[id] = { source: originalSource, line: originalLine + 1, name }
  }
  await step('dispose')
  await send('Profiler.disable')
  console.error('CPU samples', cpu.samples.length)

  const memory = []
  const snapshot = async (phase, collect = false) => {
    if (collect) await send('HeapProfiler.collectGarbage')
    memory.push({ phase, ...(await send('Runtime.getHeapUsage')), rssKiB: rssKiB() })
  }
  await snapshot('before mount after GC', true)
  const gc = []
  const traceComplete = new Promise((resolve) => {
    cdp.on('message', (_event, method, params) => {
      if (method === 'Tracing.dataCollected') {
        for (const event of params.value) {
          if (event.ph === 'X' && ['MinorGC', 'MajorGC'].includes(event.name)) {
            gc.push({ pid: event.pid, tid: event.tid, name: event.name, ts: event.ts, durationUs: event.dur })
          }
        }
      }
      if (method === 'Tracing.tracingComplete') resolve()
    })
  })
  await send('Tracing.start', { traceConfig: { includedCategories: ['devtools.timeline'] } })
  await send('HeapProfiler.startSampling', {
    samplingInterval: 8 * 1024 * 1024,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  })
  await step('mount', code)
  const { profile: allocation } = await send('HeapProfiler.stopSampling')
  await send('Tracing.end')
  await traceComplete
  assert(allocation.samples.length > 0)
  await snapshot('mounted')
  await step('dispose')
  await snapshot('disposed')
  await snapshot('disposed after GC', true)
  await step('mount', code)
  await snapshot('remounted')
  await step('dispose')
  await step('destroy')
  await snapshot('world destroyed after GC', true)
  cdp.detach()
  const control = await open('index')
  normal.destroy()
  console.error('memory and allocation', allocation.samples.length)

  const comparison = []
  const skipEqual = await open('skip-equal')
  for (const name of ['1000', 'nested-512']) {
    const { code, asset, count } = instances.get(name)
    const targetHash = baseline.runs.find(({ id }) => id === name + '-0')?.hash
    assert(targetHash)
    for (let i = 0; i < 9; i++) {
      const phase = i === 0 ? 'first' : i < 4 ? 'warmup' : 'measured'
      const order = i % 2 ? [['skip-equal', skipEqual], ['control', control]] :
        [['control', control], ['skip-equal', skipEqual]]
      const results = []
      for (const [arm, win] of order) {
        const start = performance.now()
        const { timing, ...output } = await render(win, 'replay', code, asset, count, undefined, true)
        const wallMs = performance.now() - start
        assert.equal(output.hash, targetHash)
        results.push(output)
        comparison.push({ name, i, phase, arm, mountMs: timing.reconcile, wallMs, hash: output.hash })
        console.error('experiment', name, i, arm, timing.reconcile.toFixed(2))
      }
      assert.deepEqual(...results)
    }
  }
  skipEqual.destroy()

  return {
    baselineSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    build: { bundle: true, minify: true, keepNames: true },
    counters, cpuMountMs, cpu, locations, memory, allocation, gc, comparison,
  }
}
