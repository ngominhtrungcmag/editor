// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, session } from 'electron'
import { MAIN_CHANNELS } from '../../apps/desktop/src/main-channels'
import { mainBridge } from '../../apps/desktop/src/main-manager'
import { compileProject, resolveProject, writeProject } from '../../apps/desktop/src/projects'

const provenance = JSON.parse(readFileSync(join(__dirname, 'provenance.json'), 'utf8'))
const fixture = readFileSync(join(__dirname, 'fixture.tsx'), 'utf8')
const hash = (value) => createHash('sha256').update(value).digest('hex')
const changeX = (source, before, after) => {
  const marker = `id="hero" name="hero" x={${before}}`
  assert.equal(source.split(marker).length, 2)
  return source.replace(marker, `id="hero" name="hero" x={${after}}`)
}

const evidence = {
  status: 'FAIL',
  provenance,
  environment: { electron: process.versions.electron, chrome: process.versions.chrome,
    node: process.versions.node, platform: process.platform, arch: process.arch },
  fixtureSha256: hash(fixture),
  arms: {},
  blockedNetworkRequests: [],
}
let step = 'startup'
app.setPath('userData', join(__dirname, 'profile'))
app.commandLine.appendSwitch('disable-background-networking')
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    ({ url }, callback) => {
      evidence.blockedNetworkRequests.push(new URL(url).origin)
      callback({ cancel: true })
    })

  const windows = new Map()
  const writes = []
  const trusted = (dir, event) => {
    assert(windows.has(event.sender), 'foreign renderer')
    assert.equal(windows.get(event.sender), dir, 'foreign project path')
  }
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_COMPILE, (data, event) => {
    trusted(data.dir, event)
    return compileProject(data.dir)
  })
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_WRITE, async ({ dir, edits }, event) => {
    trusted(dir, event)
    const result = await writeProject(dir, edits)
    writes.push({ dir, edits, result })
    return result
  })

  async function open(arm, dir) {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { preload: join(__dirname, 'preload.cjs'), backgroundThrottling: false, sandbox: true },
    })
    const contents = win.webContents
    windows.set(contents, dir)
    contents.once('destroyed', () => windows.delete(contents))
    await win.loadFile(join(__dirname, arm + '.html'))
    return win
  }

  for (const arm of ['baseline', 'candidate']) {
    const data = evidence.arms[arm] = {}
    const dir = join(__dirname, arm)
    mkdirSync(dir)
    const path = join(dir, 'index.tsx')
    const read = () => readFileSync(path, 'utf8')
    writeFileSync(path, fixture)
    step = arm + ' open renderer'
    const win = await open(arm, dir)
    const send = render(win)
    try {
      step = arm + ' original'
      assert(await resolveProject(dir))
      data.settings = await send('start', dir)
      assert.equal(data.settings.mathEnabled, false)
      const originalCode = await send('load')
      data.original = await send('inspect', 25)
      data.originalPng = await send('frames')
      assert.equal(read(), fixture, 'fully stamped fixture survived compiler and captures')

      step = arm + ' reactive preview'
      data.reactive = await send('reactive', 25)
      const omitIndex = (state) => JSON.parse(JSON.stringify(state, (key, value) => key === 'index' ? undefined : value))
      assert.deepEqual(omitIndex(data.reactive.restored), omitIndex(data.original))
      assert.equal(writes.filter((write) => write.dir === dir).length, 0, 'preview did not write source')

      step = arm + ' TSX reload'
      const changedSource = changeX(fixture, 25, 47)
      writeFileSync(path, changedSource)
      assert.notEqual(await send('load'), originalCode)
      data.reloaded = await send('inspect', 47)
      data.reloadedPng = await send('frames')
      assertChanged(data.originalPng, data.reloadedPng)
      assert.equal(read(), changedSource)

      data.writes = []
      for (const [action, x] of [['edit', 71], ['undo', 47], ['redo', 71]]) {
        step = arm + ' ' + action + ' and source write'
        const index = writes.length
        data[action] = await send('change', action, x)
        for (let attempt = 0; attempt < 100 && writes.length === index; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.equal(writes.length, index + 1, 'one write per editor action')
        const { dir: writtenDir, edits, result } = writes[index]
        assert.equal(writtenDir, dir)
        assert.deepEqual(edits, [{ kind: 'set', source: 'index.tsx:hero', props: { x } }])
        assert.deepEqual(result.skipped, [])
        assert.equal(result.error, undefined)
        assert.equal(read(), changeX(fixture, 25, x), 'only the hero x may change in source')
        data.writes.push({ edits, result, sourceSha256: hash(read()) })
      }
      assert.deepEqual(data.undo, data.reloaded)
      assert.deepEqual(data.redo, data.edit)
      data.editedPng = await send('frames')
      assertChanged(data.reloadedPng, data.editedPng)

      step = arm + ' reopen'
      await send('stop')
      assert(await resolveProject(dir))
      await send('start', dir)
      const editedCode = await send('load')
      data.reopened = await send('inspect', 71)
      assert.deepEqual(withoutEntityIds(data.reopened), withoutEntityIds(data.redo))
      data.reopenedPng = await send('frames')
      assert.deepEqual(data.reopenedPng, data.editedPng)
      data.editedSourceSha256 = hash(read())

      step = arm + ' failed mount'
      const failure = fixture.replace('  return <stage', '  const tree = <stage')
        .replace('</stage>\n}', '</stage>\n  if (tree) throw new Error("mount-parity intentional render failure")\n}')
      assert(failure.includes('if (tree) throw'))
      writeFileSync(path, failure)
      const broken = await compileProject(dir)
      assert(broken.ok, broken.error)
      data.failure = await send('failure', broken.code)
      writeFileSync(path, changeX(fixture, 25, 71))

      step = arm + ' repeated disposal'
      data.memory = await measureDisposal(win, send, editedCode)
    } finally {
      // Keep one window alive until both arms and rollback have flushed evidence.
      if (arm === 'candidate') win.destroy()
    }
  }

  step = 'exact baseline/candidate comparison'
  const comparable = ({ memory, ...output }) => output
  assert.deepEqual(comparable(evidence.arms.candidate), comparable(evidence.arms.baseline))
  const candidateGrowth = evidence.arms.candidate.memory.retainedGrowthBytes
  const baselineGrowth = evidence.arms.baseline.memory.retainedGrowthBytes
  assert(candidateGrowth <= Math.max(0, baselineGrowth) + 512 * 1024,
    'post-GC renderer heap grew over the baseline by more than 512 KiB')
  evidence.parity = 'PASS'

  step = 'rollback: baseline opens candidate-written source'
  const dir = join(__dirname, 'candidate')
  const win = await open('baseline', dir)
  try {
    assert(await resolveProject(dir))
    const send = render(win)
    await send('start', dir)
    await send('load')
    const state = await send('inspect', 71)
    const png = await send('frames')
    assert.deepEqual(state, evidence.arms.candidate.reopened)
    assert.deepEqual(png, evidence.arms.candidate.reopenedPng)
    const sourceSha256 = hash(readFileSync(join(dir, 'index.tsx')))
    assert.equal(sourceSha256, evidence.arms.candidate.editedSourceSha256)
    evidence.rollback = { status: 'PASS', state, png, sourceSha256 }
    await send('stop')
  } finally {
    win.destroy()
  }
  const motion = { main: 'name="hero" x={25}', second: 'name="marker" x={35}' }
  const tickerSource = "import { useTicker } from '@diffusionstudio/jsx'\n" + fixture
    .replace('const Project = () => {', 'const Project = () => {\n  const ticker = useTicker()')
  const dynamic = (source, scene) => {
    const marker = motion[scene]
    assert.equal(source.split(marker).length, 2)
    return source.replace(marker, marker.replace('}', ' + ticker.frame()}'))
  }
  const tickerFixture = dynamic(dynamic(tickerSource, 'main'), 'second')
  const ticker = evidence.multisceneTickerCapture = { fixtureSha256: hash(tickerFixture), baseline: {}, oracle: {} }

  async function withCaptureProject(arm, label, source, run) {
    const dir = join(__dirname, 'ticker-' + label)
    mkdirSync(dir)
    writeFileSync(join(dir, 'index.tsx'), source)
    const win = await open(arm, dir)
    try {
      const send = render(win)
      await send('start', dir)
      await send('load')
      await send('inspect', 25)
      await run(send)
      await send('stop')
    } finally {
      win.destroy()
    }
  }

  step = 'multiscene ticker baseline failure'
  await withCaptureProject('baseline', 'baseline', tickerFixture, async (send) => {
    for (const scene of Object.keys(motion)) {
      await assert.rejects(() => send('frames', scene, true), (error) => {
        const [message, ...stack] = error.message.split('\n')
        assert.match(message, /^TypeError: Cannot read properties of undefined \(reading 'add'\)$/)
        assert(stack.some((line) => line.includes('RuntimeDocument.setProperty')), error.message)
        ticker.baseline[scene] = {
          message, stack: stack.map((line) => line.replace(/file:\/\/.*\.js:/, 'renderer.js:')),
        }
        return true
      })
    }
  })

  for (const scene of Object.keys(motion)) {
    step = 'multiscene ticker oracle for ' + scene
    // The discarded scene stays fixed in the oracle so the baseline can render the moving scene.
    const source = dynamic(tickerSource, scene)
    await withCaptureProject('baseline', 'oracle-' + scene, source, async (send) => {
      const png = (await send('frames', scene, true))[scene]
      assert.equal(png[0].hash, evidence.arms.baseline.originalPng[scene][0].hash, 'ticker starts at rest')
      ticker.oracle[scene] = { fixtureSha256: hash(source), png }
    })
  }

  step = 'multiscene ticker candidate frames'
  await withCaptureProject('candidate', 'candidate', tickerFixture, async (send) => {
    ticker.candidate = await send('frames', null, true)
    assert.deepEqual(ticker.candidate, Object.fromEntries(Object.entries(ticker.oracle)
      .map(([scene, { png }]) => [scene, png])))
  })
  ticker.status = 'PASS'
  const toggle = (source, scene) => {
    const marker = motion[scene]
    assert.equal(source.split(marker).length, 2)
    const end = source.indexOf('/>', source.indexOf(marker))
    assert(end >= 0)
    return source.slice(0, end + 2) + `
      {ticker.frame() % 24 === 12 && <group name="flash">
        <rect x={12} y={115} width={16} height={12} fill="#ff00ff" />
      </group>}` + source.slice(end + 2)
  }
  const structuralFixture = toggle(toggle(tickerSource, 'main'), 'second')
  const structural = evidence.multisceneStructuralCapture = {
    fixtureSha256: hash(structuralFixture), baseline: {}, oracle: {},
  }

  step = 'multiscene structural baseline failure'
  await withCaptureProject('baseline', 'structural-baseline', structuralFixture, async (send) => {
    for (const scene of Object.keys(motion)) {
      await assert.rejects(() => send('frames', scene, false, true), (error) => {
        const [message, ...stack] = error.message.split('\n')
        assert.match(message, /^(RangeError: Maximum call stack size exceeded|TypeError: Cannot read properties of undefined \(reading 'add'\))$/, error.message)
        const origin = message.startsWith('RangeError') ? /propagateTimeRangeDown|bubbleTimeRangeUp/ : /RuntimeDocument\.insertNode|appendChild/
        assert(stack.some((line) => origin.test(line)), error.message)
        structural.baseline[scene] = {
          message, stack: stack.map((line) => line.replace(/file:\/\/.*\.js:/, 'renderer.js:')),
        }
        return true
      })
    }
  })

  for (const scene of Object.keys(motion)) {
    step = 'multiscene structural oracle for ' + scene
    const source = toggle(tickerSource, scene)
    await withCaptureProject('baseline', 'structural-oracle-' + scene, source, async (send) => {
      const png = (await send('frames', scene, false, true))[scene]
      const original = evidence.arms.baseline.originalPng[scene]
      assert.equal(png[0].hash, original[0].hash, 'conditional starts absent')
      assert.notEqual(png[1].hash, original[1].hash, 'conditional inserts at frame 12')
      assert.equal(png[2].hash, original[2].hash, 'conditional removes at frame 24')
      structural.oracle[scene] = { fixtureSha256: hash(source), png }
    })
  }

  step = 'multiscene structural candidate frames'
  await withCaptureProject('candidate', 'structural-candidate', structuralFixture, async (send) => {
    structural.candidate = await send('frames', null, false, true)
    assert.deepEqual(structural.candidate, Object.fromEntries(Object.entries(structural.oracle)
      .map(([scene, { png }]) => [scene, png])))
  })
  structural.status = 'PASS'
  assert.deepEqual(evidence.blockedNetworkRequests, [])
  evidence.status = 'PASS'
  await finish(0)
}).catch(async (error) => {
  evidence.failure = { step, message: error.message, stack: error.stack }
  console.error(step, error)
  await finish(1)
})

function render(win) {
  return (method, ...args) => win.webContents.executeJavaScript(
    `Promise.resolve().then(() => mountParity[${JSON.stringify(method)}](...${JSON.stringify(args)})).catch(e => { throw Error(e.stack) })`,
  )
}

function assertChanged(before, after) {
  assert.deepEqual(after.second, before.second, 'second scene stayed pixel-exact')
  assert(before.main.every(({ hash }, i) => hash !== after.main[i].hash), 'edit changed every main scene PNG')
}

function withoutEntityIds(state) {
  return JSON.parse(JSON.stringify(state, (key, value) => key === 'id' ? undefined : value))
}

async function measureDisposal(win, send, code) {
  const cdp = win.webContents.debugger
  cdp.attach('1.3')
  const samples = []
  const snapshot = async (cycles) => {
    await cdp.sendCommand('HeapProfiler.collectGarbage')
    const heap = await cdp.sendCommand('Runtime.getHeapUsage')
    const rssKiB = app.getAppMetrics().find(({ pid }) => pid === win.webContents.getOSProcessId())?.memory.workingSetSize
    samples.push({ cycles, ...heap, rssKiB })
  }
  try {
    await send('dispose')
    await snapshot(0)
    let empty
    for (let i = 1; i <= 5; i++) {
      empty = await send('repeat', code, 10, 71)
      await snapshot(i * 10)
    }
    await send('stop')
    await snapshot('world destroyed')
    return { samples, empty, retainedGrowthBytes: samples[5].usedSize - samples[1].usedSize }
  } finally {
    cdp.detach()
  }
}

async function finish(status) {
  await new Promise((resolve, reject) => {
    process.stdout.write(JSON.stringify(evidence, null, 2) + '\n', (error) => error ? reject(error) : resolve())
  })
  app.exit(status)
}
