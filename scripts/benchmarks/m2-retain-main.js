// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app, BrowserWindow, session } from 'electron'
import { compileProject, writeProject } from '../../apps/desktop/src/projects'
import { hash } from './m2-contract.mjs'
import { sourceFor } from './m2-fixture.mjs'

const dir = resolve(process.argv[2])
const { kind, arm, cycles, probe, control, artifacts } = JSON.parse(readFileSync(join(dir, 'config.json')))
const data = { arm, cycles, probe, control, status: 'ERROR', environment: {
  ...process.versions, platform: process.platform, arch: process.arch,
}, fixtures: {}, edits: [], memory: [], snapshots: [], allocations: [], samples: [] }
const errors = []
let step = 'startup'
app.setPath('userData', join(dir, 'profile'))
app.on('window-all-closed', () => {})
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('force-device-scale-factor', '1')

async function project(name, value) {
  const projectDir = join(dir, name)
  mkdirSync(projectDir)
  const file = join(projectDir, 'index.tsx')
  const source = sourceFor({ count: 16, width: 640, height: 360, fps: 60 })
    .replace('name="main"', 'name="' + name + '"')
    .replace('name="track-0"', 'name="' + name + '-track"')
    .replace('value={100}', 'value={' + value + '}')
  writeFileSync(file, source)
  const p = { name, dir: projectDir, file, source, value }
  p.code = await compile(p, source)
  return p
}

async function compile(p, source) {
  const before = performance.now()
  const result = await compileProject(p.dir)
  assert(result.ok, result.error)
  assert.equal(readFileSync(p.file, 'utf8'), source, 'compiler rewrote stamped source')
  const versions = data.fixtures[p.name] ??= []
  versions.push({ sourceSha256: hash(source), codeSha256: hash(result.code),
    compileMs: performance.now() - before })
  return result.code
}

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_, callback) => {
      errors.push('unexpected outbound request')
      callback({ cancel: true })
    })
  const win = new BrowserWindow({ show: false, width: 1600, height: 1560,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const wc = win.webContents
  const cdp = wc.debugger
  const send = (method, params) => cdp.sendCommand(method, params)
  wc.on('console-message', ({ level, message }) => {
    if (level === 'error' || level === 3) errors.push(message)
  })
  wc.on('render-process-gone', (_, details) => errors.push(details.reason))
  let globalId
  async function render(method, ...args) {
    const { result, exceptionDetails } = await send('Runtime.callFunctionOn', {
      objectId: globalId, functionDeclaration: 'function(method, ...args) { return this.m2Retain[method](...args) }',
      arguments: [method, ...args].map(value => ({ value })), awaitPromise: true, returnByValue: true,
    })
    assert(!exceptionDetails, exceptionDetails?.exception?.description ?? exceptionDetails?.text)
    return result.value
  }

  async function memory(phase, cycle, snapshot = false) {
    step = phase + ' at cycle ' + cycle
    if (probe && globalId && phase !== 'world destroyed') {
      await render('settle')
    }
    await send('HeapProfiler.collectGarbage')
    const usage = await send('Runtime.getHeapUsage')
    const entry = { phase, cycle, ...usage, dom: await send('Memory.getDOMCounters'),
      rss: app.getAppMetrics().map(({ pid, type, memory }) => ({ pid, type, workingSetKiB: memory.workingSetSize })) }
    if (probe && globalId && phase !== 'world destroyed') entry.runtime = await render('stats')
    data.memory.push(entry)
    if (snapshot) {
      const name = `${cycle}-${phase.replaceAll(' ', '-')}.heapsnapshot`
      const file = join(artifacts, name)
      const fd = openSync(file + '.partial', 'wx', 0o600)
      let bytes = 0, error
      const chunk = (_, method, params) => {
        if (method !== 'HeapProfiler.addHeapSnapshotChunk' || error) return
        try {
          const buffer = Buffer.from(params.chunk)
          bytes += buffer.length
          assert(bytes <= 128 * 1024 ** 2, 'heap snapshot exceeded 128 MiB')
          for (let offset = 0; offset < buffer.length;) {
            const written = writeSync(fd, buffer, offset, buffer.length - offset)
            assert(written > 0, 'short heap snapshot write')
            offset += written
          }
        } catch (failure) { error = failure }
      }
      cdp.on('message', chunk)
      try {
        await send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
        if (error) throw error
        assert(bytes > 0, 'empty heap snapshot')
      } finally {
        cdp.off('message', chunk)
        closeSync(fd)
      }
      renameSync(file + '.partial', file)
      data.snapshots.push({ name, phase, cycle, bytes })
    }
    return usage.usedSize
  }

  async function phase(name, profileCycle, run) {
    step = name
    if (profileCycle) await send('HeapProfiler.startSampling', {
      samplingInterval: 4096, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true,
    })
    const before = performance.now()
    try {
      const result = await run()
      return { ms: performance.now() - before, result }
    } finally {
      if (profileCycle) {
        const { profile: sampling } = await send('HeapProfiler.stopSampling')
        data.allocations.push({ phase: name, cycle: profileCycle, profile: sampling })
      }
    }
  }

  async function visit(p, mode, split = false) {
    const { result: cleanup } = await phase('dispose previous', false, () => render('dispose'))
    if (mode === 'idle') {
      await render('settle')
      return { cleanup }
    }
    if (split || mode === 'evaluate') await phase('open', false, () => render('open', p.code, mode !== 'evaluate'))
    if (mode === 'evaluate') return { cleanup }
    await phase('mount', false, () => render('mount', split ? null : p.code, p.name))
    if (mode === 'mount') return { cleanup }
    const workflow = await phase('workflow', false, () => render('workflow', p.name, p.value))
    return { cleanup, workflow }
  }

  try {
    step = 'fixture compile'
    const a = await project('alpha', 100)
    const b = await project('beta', 135)
    await win.loadFile(join(__dirname, arm + '.html'))
    cdp.attach('1.3')
    const { result } = await send('Runtime.evaluate', { expression: 'globalThis', objectGroup: 'retain' })
    globalId = result.objectId
    assert(globalId, 'missing renderer global handle')
    if (probe) await send('HeapProfiler.enable')
    data.settings = await render('start')
    if (control === 'full') {
      const { workflow } = await visit(a, control)
      data.firstWorkflow = workflow
      for (const [action, value] of [['edit', 148], ['undo', 100], ['redo', 148]]) {
        step = action
        const edit = await render('edit', action, value)
        assert.deepEqual(edit.edits, [{ kind: 'set', source: 'index.tsx:hero-c', props: { value } }])
        assert.deepEqual(edit.history, [action !== 'undo', action === 'undo'])
        const written = await writeProject(a.dir, edit.edits)
        assert.deepEqual(written.skipped, [])
        assert.equal(written.error, undefined)
        const source = a.source.replace('value={100}', 'value={' + value + '}')
        assert.equal(readFileSync(a.file, 'utf8'), source)
        data.edits.push({ action, ...edit, sourceSha256: hash(source) })
      }
      a.value = 148
      a.code = await compile(a, a.source.replace('value={100}', 'value={148}'))
    }
    if (kind !== 'cold') {
      for (const p of [b, a, b, a]) await visit(p, control, probe)
    }
    const empty = await render('dispose')
    const anchor = await memory('disposed', 0, probe === 'heap')
    const parity = []
    for (let cycle = 1; cycle <= cycles; cycle++) {
      const before = performance.now()
      for (const [index, p] of [b, a].entries()) {
        // Profile one representative project per process so the two probes never overlap.
        if (probe && cycle === 1 && index === 0 && control === 'full') {
          await render('dispose')
          for (const [name, args] of [
            ['open', [p.code, true]], ['mount', [null, p.name]], ['workflow', [p.name, p.value]], ['dispose', []],
          ]) {
            const span = await phase(name, probe === 'allocation' ? cycle : null, () => render(name, ...args))
            if (name === 'workflow') parity.push(withoutClock(span.result))
            if (name === 'dispose') assert.deepEqual(span.result, empty)
            await memory(name, cycle, probe === 'heap')
          }
        } else {
          const { cleanup, workflow } = await visit(p, control, probe)
          assert.deepEqual(cleanup, empty)
          if (workflow) {
            parity.push(withoutClock(workflow.result))
            if (!probe) data.samples.push({ cycle, project: p.name, workflowMs: workflow.ms,
              frameTimestampsMs: workflow.result.hits.map(hit => hit.timestamp) })
          }
        }
      }
      if (!probe) data.samples.push({ cycle, pairMs: performance.now() - before })
      if (cycle % 35 === 0 || cycle === cycles) {
        assert.deepEqual(await render('dispose'), empty)
        const used = await memory('disposed', cycle, probe === 'heap' && (cycle === 35 || cycle === cycles))
        if (cycle === 35) data.firstBlockGrowthBytes = used - anchor
      }
    }
    data.paritySha256 = hash(JSON.stringify(parity))
    await phase('controller detached', probe === 'allocation' ? cycles : null, () => render('detach'))
    await memory('controller detached', cycles, probe === 'heap')
    const destroyed = await phase('world destroyed', probe === 'allocation' ? cycles : null, () => render('destroy'))
    if (probe) data.worldAfterDestroy = destroyed.result
    await send('Runtime.releaseObjectGroup', { objectGroup: 'retain' })
    globalId = undefined
    await memory('world destroyed', cycles, probe === 'heap')
    assert.deepEqual(errors, [])
    data.status = 'COMPLETE'
  } finally {
    if (cdp.isAttached()) cdp.detach()
    win.destroy()
  }
}).catch(error => {
  data.failure = { step, message: error.message, stack: error.stack }
}).finally(() => {
  writeFileSync(join(dir, 'result.json'), JSON.stringify(data))
  app.exit(data.status === 'COMPLETE' ? 0 : 1)
})

function withoutClock({ hits, ...rest }) {
  return { ...rest, hits: hits.map(({ timestamp: _timestamp, ...hit }) => hit) }
}
