// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, session } from 'electron'
import { compileProject, writeProject } from '../../apps/desktop/src/projects'
import { hash } from './m2-contract.mjs'
import { sourceFor } from './m2-fixture.mjs'

const evidenceFile = join(__dirname, 'evidence.json')
const evidence = JSON.parse(readFileSync(evidenceFile, 'utf8'))
const blockSize = 35
const totalCycles = 10 * blockSize
Object.assign(evidence, {
  environment: { ...process.versions, platform: process.platform, arch: process.arch },
  retainedGrowthLimitBytes: 512 * 1024,
  fixtures: {}, edits: [], cycles: [], memory: [], disposalBlocks: [], blockedNetwork: [], rendererErrors: [],
})
let step = 'startup'
app.setPath('userData', join(__dirname, 'profile'))
app.on('window-all-closed', () => {})
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('force-device-scale-factor', '1')

async function project(name, value) {
  const dir = join(__dirname, name)
  mkdirSync(dir)
  const file = join(dir, 'index.tsx')
  const source = sourceFor({ count: 16, width: 640, height: 360, fps: 60 })
    .replace('name="main"', 'name="' + name + '"')
    .replace('name="track-0"', 'name="' + name + '-track"')
    .replace('value={100}', 'value={' + value + '}')
  writeFileSync(file, source)
  const compile = async () => {
    const before = readFileSync(file, 'utf8')
    const result = await compileProject(dir)
    assert(result.ok, result.error)
    assert.equal(readFileSync(file, 'utf8'), before, 'compiler rewrote stamped source')
    return result.code
  }
  const code = await compile()
  evidence.fixtures[name] = { sourceSha256: hash(source), codeSha256: hash(code.replaceAll(dir, '<fixture>')) }
  return { name, dir, file, source, code, compile, value }
}

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    ({ url }, callback) => {
      evidence.blockedNetwork.push(new URL(url).origin)
      callback({ cancel: true })
    })
  const win = new BrowserWindow({ show: false, width: 1600, height: 1560,
    webPreferences: { sandbox: true, backgroundThrottling: false } })
  const wc = win.webContents
  wc.on('console-message', ({ level, message }) => {
    if (level === 'error' || level === 3) evidence.rendererErrors.push(message)
  })
  const cdp = wc.debugger
  let globalId
  async function render(method, ...args) {
    // Keep the evaluated function stable and copy results by value. The only
    // remote handle is for the page global, which already lives with the page.
    const { result, exceptionDetails } = await cdp.sendCommand('Runtime.callFunctionOn', {
      objectId: globalId,
      functionDeclaration: 'function(method, ...args) { return this.m2Lifecycle[method](...args) }',
      arguments: [method, ...args].map((value) => ({ value })),
      awaitPromise: true,
      returnByValue: true,
    })
    assert(!exceptionDetails, exceptionDetails?.exception?.description ?? exceptionDetails?.text)
    return result.value
  }
  async function snapshot(phase, cycle, collect = false) {
    if (collect) await cdp.sendCommand('HeapProfiler.collectGarbage')
    const result = {
      phase, cycle, collect, ...await cdp.sendCommand('Runtime.getHeapUsage'),
      dom: await cdp.sendCommand('Memory.getDOMCounters'),
      rss: app.getAppMetrics().map(({ pid, type, memory }) => ({ pid, type, workingSetKiB: memory.workingSetSize })),
    }
    evidence.memory.push(result)
    writeFileSync(evidenceFile, JSON.stringify(evidence))
    return result
  }
  try {
    const a = await project('alpha', 100)
    const b = await project('beta', 135)
    await win.loadFile(join(__dirname, 'index.html'))
    cdp.attach('1.3')
    const { result } = await cdp.sendCommand('Runtime.evaluate', { expression: 'globalThis', objectGroup: 'lifecycle' })
    globalId = result.objectId
    assert(globalId, 'missing renderer global handle')
    evidence.settings = await render('start')
    step = 'edit and persist keyframe'
    evidence.initial = await render('open', a.code, a.name, a.value)
    for (const [action, value] of [['edit', 148], ['undo', 100], ['redo', 148]]) {
      const result = await render('edit', action, value)
      assert.deepEqual(result.edits, [{ kind: 'set', source: 'index.tsx:hero-c', props: { value } }])
      assert.deepEqual(result.history, [action !== 'undo', action === 'undo'])
      const written = await writeProject(a.dir, result.edits)
      assert.deepEqual(written.skipped, [])
      assert.equal(written.error, undefined)
      const source = readFileSync(a.file, 'utf8')
      assert.equal(source, a.source.replace('value={100}', 'value={' + value + '}'))
      evidence.edits.push({ action, ...result, sourceSha256: hash(source) })
    }
    a.code = await a.compile()
    a.value = 148
    evidence.fixtures.alpha.editedCodeSha256 = hash(a.code.replaceAll(a.dir, '<fixture>'))

    step = 'warmup and GC'
    for (const p of [b, a, b, a]) await render('open', p.code, p.name, p.value)
    evidence.beforeCleanup = await render('dispose')
    await snapshot('before', 0)
    const pre = await snapshot('before post-GC', 0, true)
    let previous = pre
    for (let cycle = 1; cycle <= totalCycles; cycle++) {
      step = 'switch cycle ' + cycle
      for (const p of [b, a]) evidence.cycles.push({ cycle: cycle - 1, ...await render('open', p.code, p.name, p.value) })
      if (cycle % blockSize === 0) {
        const cleanup = await render('dispose')
        assert.deepEqual(cleanup, evidence.beforeCleanup)
        if (cycle === blockSize) evidence.afterCleanup = cleanup
        if (cycle === 2 * blockSize) evidence.afterExtensionCleanup = cleanup
        await snapshot('after disposal', cycle)
        const post = await snapshot('after disposal post-GC', cycle, true)
        const growthBytes = post.usedSize - previous.usedSize
        evidence.disposalBlocks.push({ cycle, cleanup, growthBytes, totalGrowthBytes: post.usedSize - pre.usedSize })
        if (cycle === blockSize) evidence.retainedGrowthBytes = growthBytes
        if (cycle === 2 * blockSize) evidence.extensionGrowthBytes = growthBytes
        previous = post
      } else if (cycle % 5 === 0) {
        await snapshot('mounted post-GC', cycle, true)
      }
    }
    step = 'world destruction and GC'
    await render('stop')
    await cdp.sendCommand('Runtime.releaseObjectGroup', { objectGroup: 'lifecycle' })
    await snapshot('world destroyed post-GC', totalCycles, true)
    step = 'renderer errors and network checks'
    assert.deepEqual(evidence.rendererErrors, [])
    assert.deepEqual(evidence.blockedNetwork, [])
    step = 'first 35 cycles heap gate'
    assert(evidence.retainedGrowthBytes <= evidence.retainedGrowthLimitBytes, 'post-GC heap grew by more than 512 KiB')
    evidence.status = 'PASS'
  } finally {
    if (cdp.isAttached()) cdp.detach()
    win.destroy()
  }
}).catch((error) => {
  evidence.failure = { step, message: error.message, stack: error.stack }
  console.error('M2 lifecycle', step, error)
}).finally(() => {
  writeFileSync(evidenceFile, JSON.stringify(evidence))
  app.exit(evidence.status === 'PASS' ? 0 : 1)
})
