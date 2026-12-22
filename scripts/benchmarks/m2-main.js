// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { arch, cpus, platform, release, totalmem } from 'node:os'
import { SourceMap } from 'node:module'
import { join, relative } from 'node:path'
import { app, BrowserWindow, session, screen } from 'electron'
import { compileProject, writeProject } from '../../apps/desktop/src/projects'
import { hash, matchGolden, stats } from './m2-contract.mjs'
import { audioTarget, scenarios, seed, smoke, sourceFor, target } from './m2-fixture.mjs'

const config = JSON.parse(readFileSync(join(__dirname, 'm2.json'), 'utf8'))
const { schema, mode, provenance, reference } = config
const specs = config.smoke ? smoke : scenarios
const targetIds = config.smoke ? specs.slice(0, 2).map(({ id }) => id) : [target, audioTarget]
const evidence = { schema, mode, seed, smoke: config.smoke, status: 'FAIL',
  provenance, specs, environment: {}, golden: {}, runs: [], blockedNetworkRequests: [] }
let step = 'startup'

app.setPath('userData', join(__dirname, 'profile'))
app.on('window-all-closed', () => {})
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('force-device-scale-factor', '1')

// Keep process-level samples separate so renderer, GPU and utility-process
// memory can be inspected independently. Electron exposes a slightly
// different set of fields on each platform, so preserve every numeric field
// instead of collapsing the sample into one combined RSS value.
const processMetrics = () => app.getAppMetrics().map(({ pid, type, name, serviceName, memory = {}, cpu = {} }) => ({
  pid,
  type,
  name: name ?? null,
  serviceName: serviceName ?? null,
  workingSetKiB: memory.workingSetSize ?? null,
  peakWorkingSetKiB: memory.peakWorkingSetSize ?? null,
  privateBytesKiB: memory.privateBytes ?? null,
  sharedBytesKiB: memory.sharedBytes ?? null,
  cpuPercent: cpu.percentCPUUsage ?? null,
}))
const render = (win, name, ...args) => win.webContents.executeJavaScript(
  'Promise.resolve().then(() => window.m2.' + name + '(' + args.map((arg) => JSON.stringify(arg)).join(',') +
  ')).catch(error => { throw Error(error.stack) })',
)

async function open(arm) {
  const win = new BrowserWindow({ show: false, width: 1600, height: 1560,
    webPreferences: { sandbox: true, backgroundThrottling: false } })
  win.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error' || level === 3) {
      console.error('renderer:', message)
      win.m2Error = message
    }
  })
  await win.loadFile(join(__dirname, arm + '.html'))
  assert(await win.webContents.executeJavaScript('Boolean(window.m2)'), 'renderer did not initialize')
  return win
}

async function project(spec) {
  if (!spec.count) return {}
  const dir = join(__dirname, spec.id)
  mkdirSync(dir)
  const source = sourceFor(spec)
  const entry = join(dir, 'index.tsx')
  writeFileSync(entry, source)
  const compile = async () => {
    const result = await compileProject(dir)
    assert(result.ok, result.error)
    return result.code
  }
  const code = await compile()
  assert.equal(readFileSync(entry, 'utf8'), source, 'compiler rewrote stamped fixture')
  // esbuild's generated source comments contain the temporary project path.
  const portableCode = code.replaceAll(dir + '/', '<fixture>/').replaceAll(relative(process.cwd(), dir) + '/', '<fixture>/')
  return { dir, code, source, entry, compile, input: { source: hash(source), compiled: hash(portableCode) } }
}

async function sourceContract(win, { dir, entry, source, code, compile }) {
  const edits = await render(win, 'source', code, false)
  const template = 'id="hero" name="hero" x={25}'
  assert.equal(source.split(template).length, 2)
  const expected = [71, 25, 71].map((x) => ({ kind: 'set', source: 'index.tsx:hero', props: { x } }))
  assert.deepEqual(edits, expected, 'edit, undo and redo emitted unexpected source edits')
  const hashes = []
  try {
    for (const edit of edits) {
      const result = await writeProject(dir, [edit])
      assert.deepEqual(result.skipped, [])
      assert.equal(result.error, undefined)
      const x = edit.props.x
      const updated = readFileSync(entry, 'utf8')
      assert.equal(updated, source.replace(template, template.replace('25', String(x))), 'source bytes after write')
      hashes.push(hash(updated))
    }
    const reopened = await render(win, 'source', await compile(), true)
    return { edits, hashes, reopened }
  } finally {
    writeFileSync(entry, source)
  }
}

function foldMetrics(spec, metrics) {
  if (!metrics.steps) return metrics
  const budget = 1000 / spec.fps
  const frames = metrics.schedule.map(([, interval, , work]) => [interval, work])
  const frameStats = stats(frames.map(([interval]) => interval))
  const timelineMs = metrics.steps.reduce((total, step) => total + step[4], 0)
  const systems = Object.fromEntries(metrics.stepOrder.map((name, i) => [name + 'Ms',
    metrics.steps.reduce((total, step) => total + step[i], 0)]))
  return {
    ...metrics, ...systems, timelineMs, frames: frames.length, frameStats,
    overBudgetWork: frames.filter(([, work]) => work > budget).length,
    blockingMs: frames.reduce((total, [, work]) => total + Math.max(0, work - 50), 0),
    estimatedDroppedFrames: frames.reduce((total, [interval]) => total + Math.max(0, Math.round(interval / budget) - 1), 0),
  }
}

async function run(win, spec, beforeClose) {
  await render(win, 'open')
  try {
    const result = await render(win, 'run')
    result.metrics = foldMetrics(spec, result.metrics)
    if (beforeClose) await beforeClose()
    return result
  } finally {
    const cleanup = await render(win, 'close')
    if (spec.count) assert(cleanup && cleanup.roots === 0, 'world cleanup missing')
    assert.equal(win.m2Error, undefined, 'renderer reported an uncaught benchmark error')
  }
}

function verify(id, result) {
  if (!evidence.golden[id]) evidence.golden[id] = result
  matchGolden(evidence.golden[id], result, id + ' repeat')
  if (reference) matchGolden(reference.golden[id], result, id + ' frozen')
}

function verifySamples(spec, start) {
  const runs = evidence.runs.slice(start).filter((run) => run.phase === 'measured')
  const metrics = spec.count ? ['workflowMs', 'dragMs', 'seekMs', 'timelineMs', 'playbackMs', 'motionMs', 'transformMs', 'renderMs'] :
    ['workflowMs', 'waveformMs', 'silenceMs']
  const arms = mode === 'compare' ? ['baseline', 'candidate'] : ['baseline']
  const summary = Object.fromEntries(arms.map((arm) => [arm, Object.fromEntries(metrics.map((metric) => [
    metric, stats(runs.filter((run) => run.arm === arm).map((run) => run.metrics[metric])),
  ]))]))
  if (mode === 'compare') {
    const b = summary.baseline
    const c = summary.candidate
    summary.gates = targetIds.includes(spec.id) && !config.smoke ? Object.fromEntries(metrics.map((metric) => [
      metric, { medianRatio: b[metric].median ? c[metric].median / b[metric].median : null,
        p95Ratio: b[metric].p95 ? c[metric].p95 / b[metric].p95 : null,
        passes: b[metric].median > 0 && b[metric].p95 > 0 &&
          c[metric].median <= b[metric].median * (metric === 'workflowMs' ? 0.9 : 0.8) &&
          c[metric].p95 <= b[metric].p95 * 1.05 },
    ])) : null
  }
  return summary
}

async function releaseRun(spec, fixture) {
  const arms = mode === 'compare' ? ['baseline', 'candidate'] : ['baseline']
  const windows = {}
  const first = evidence.runs.length
  try {
    const warmups = config.smoke ? 0 : 3
    const measured = config.smoke ? 2 : targetIds.includes(spec.id) ? 20 : 5
    for (let pair = 0; pair < 1 + warmups + measured; pair++) {
      const order = pair % 2 ? [...arms].reverse() : arms
      const phase = pair === 0 ? 'cold' : pair <= warmups ? 'warmup' : 'measured'
      for (const arm of order) {
        step = [spec.id, phase, pair, arm].join('/')
        if (!windows[arm]) {
          windows[arm] = await open(arm)
          await render(windows[arm], 'prepare', spec, fixture.code)
        }
        const win = windows[arm]
        const processBefore = processMetrics()
        const result = await run(win, spec)
        verify(spec.id, { ...result.golden, ...(fixture.input ? { fixture: fixture.input } : {}) })
        const processAfter = processMetrics()
        evidence.runs.push({ fixture: spec.id, arm, pair, phase, metrics: result.metrics,
          // Keep the historical aliases while exposing the richer process
          // samples required by the baseline contract.
          processBefore, processAfter, rssBefore: processBefore, rssAfter: processAfter })
      }
    }
    if (spec.count) for (const arm of arms) verify(spec.id + '/source', await sourceContract(windows[arm], fixture))
    return verifySamples(spec, first)
  } finally {
    for (const win of Object.values(windows)) win.destroy()
  }
}

async function profileRun(spec, fixture) {
  const validate = (result) => verify(spec.id, { ...result.golden, ...(fixture.input ? { fixture: fixture.input } : {}) })
  step = spec.id + '/counters'
  const counts = await open('counts')
  let counted
  try {
    await render(counts, 'prepare', spec, fixture.code)
    counted = await run(counts, spec)
    validate(counted)
  } finally {
    counts.destroy()
  }

  const win = await open('baseline')
  const cdp = win.webContents.debugger
  try {
    await render(win, 'prepare', spec, fixture.code)
    validate(await run(win, spec))
    cdp.attach('1.3')
    const send = async (method, params) => {
      let timeout
      try {
        return await Promise.race([cdp.sendCommand(method, params), new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error('CDP ' + method + ' timed out')), 25000)
        })])
      } finally {
        clearTimeout(timeout)
      }
    }
    const memory = []
    async function snapshot(phase, collect = false) {
      if (collect) await send('HeapProfiler.collectGarbage')
      const process = processMetrics()
      const usage = { phase, ...(await send('Runtime.getHeapUsage')), process, rss: process }
      memory.push(usage)
      return usage
    }

    step = spec.id + '/CPU sampling'
    await send('Profiler.enable')
    await send('Profiler.setSamplingInterval', { interval: 1000 })
    await send('Profiler.start')
    const cpuRun = await run(win, spec)
    const { profile: cpu } = await send('Profiler.stop')
    assert(cpu.samples.length > 0, 'empty CPU profile')
    await send('Profiler.disable')
    validate(cpuRun)
    const map = new SourceMap(JSON.parse(readFileSync(join(__dirname, 'baseline.js.map'), 'utf8')))
    const locations = {}
    for (const { id, callFrame } of cpu.nodes) {
      if (!callFrame.url.endsWith('/baseline.js') || callFrame.lineNumber < 0) continue
      const { originalSource, originalLine, name } = map.findEntry(callFrame.lineNumber, callFrame.columnNumber)
      if (originalSource) locations[id] = { source: originalSource, line: originalLine + 1, name }
    }

    const events = []
    const traceComplete = new Promise((resolve) => cdp.on('message', (_event, method, params) => {
      if (method === 'Tracing.tracingComplete') resolve()
      if (method === 'Tracing.dataCollected') for (const event of params.value) {
        if (event.ph === 'M' || (event.ph === 'X' && /GC|RunTask|Worker|FunctionCall/.test(event.name))) {
          events.push({ name: event.name, pid: event.pid, tid: event.tid, ts: event.ts, dur: event.dur, args: event.args })
        }
      }
    }))
    step = spec.id + '/allocation setup'
    await snapshot('after warmup and GC', true)
    step = spec.id + '/allocation run'
    const allocationBefore = await snapshot('mounted before allocation run')
    const heapRun = await run(win, spec, async () => {
      await snapshot('mounted after allocation run')
    })
    const allocationAfter = memory.at(-1)
    const allocation = {
      source: 'Runtime.getHeapUsage',
      before: allocationBefore,
      after: allocationAfter,
      estimatedUsedHeapDelta: allocationAfter.usedSize - allocationBefore.usedSize,
      estimatedTotalHeapDelta: allocationAfter.totalSize - allocationBefore.totalSize,
    }
    validate(heapRun)
    step = spec.id + '/trace setup'
    await send('Tracing.start', { traceConfig: { includedCategories: ['devtools.timeline', 'toplevel'] } })
    step = spec.id + '/trace run'
    const traceRun = await run(win, spec)
    step = spec.id + '/trace flush'
    await send('Tracing.end')
    let timeout
    try {
      await Promise.race([traceComplete, new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error('Tracing.tracingComplete timed out')), 25000)
      })])
    } finally {
      clearTimeout(timeout)
    }
    allocation.gc = events.filter(({ name }) => name === 'MinorGC' || name === 'MajorGC')
    step = spec.id + '/lifecycle'
    await snapshot('after run')
    await snapshot('after run and GC', true)
    validate(traceRun)
    for (let cycle = 1; cycle <= 5; cycle++) {
      validate(await run(win, spec))
      await snapshot('after cycle ' + cycle + ' and GC', true)
    }
    await render(win, 'clear')
    await snapshot('after fixture disposal and GC', true)
    return {
      cpu, locations, allocation, events, memory,
      counted: counted.metrics, cpuRun: cpuRun.metrics, heapRun: heapRun.metrics, traceRun: traceRun.metrics,
    }
  } finally {
    if (cdp.isAttached()) cdp.detach()
    win.destroy()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({
    urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'],
  }, ({ url }, callback) => {
    evidence.blockedNetworkRequests.push(new URL(url).origin)
    callback({ cancel: true })
  })
  evidence.environment = {
    electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
    platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, ramBytes: totalmem(),
    display: { size: screen.getPrimaryDisplay().size, scaleFactor: screen.getPrimaryDisplay().scaleFactor },
  }
  if (reference) assert.deepEqual(evidence.environment, reference.environment, 'environment differs from baseline')
  const selected = mode === 'profile' ? specs.filter(({ id }) => targetIds.includes(id) || id === 'static-1000') : specs
  const destination = mode === 'profile' ? (evidence.profiles = {}) : (evidence.summaries = {})
  for (const spec of selected) {
    step = spec.id
    console.error('M2', mode, spec.id)
    const fixture = await project(spec)
    destination[spec.id] = mode === 'profile' ? await profileRun(spec, fixture) : await releaseRun(spec, fixture)
  }
  assert.equal(evidence.blockedNetworkRequests.length, 0, 'unexpected network request')
  evidence.status = 'PASS'
  writeFileSync(join(__dirname, 'result.json'), JSON.stringify(evidence))
  app.exit(0)
}).catch((error) => {
  console.error('M2', step, error.stack)
  app.exit(1)
})
