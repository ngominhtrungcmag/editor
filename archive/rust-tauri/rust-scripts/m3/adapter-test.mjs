// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { createDevMediaAdapter, workerBinary } from './adapter-main.mjs'
import { bundleRenderer, writeElectronEntry } from './adapter-launch.mjs'
import { mono } from './fixtures.mjs'
import { probeOracle } from './oracle.mjs'

const code = (code) => ({ code })
const probe = { operation: 'probe', assetId: 'short' }
const digest = 'a'.repeat(64)

function setup(t, bindings = {}) {
  const adapter = createDevMediaAdapter({ probe: probeOracle, ...bindings })
  t.after(() => adapter.close())
  adapter.setProject('alpha', 1)
  return adapter
}

test('fixed release worker matches the existing TypeScript WAV probe fields', async (t) => {
  const native = setup(t)
  const ts = setup(t, { host: null })
  const actual = await native.run(probe)
  const expected = await ts.run(probe)
  assert.equal(actual.backend, 'native')
  assert.equal(expected.backend, 'ts')
  assert.deepEqual(actual.value, expected.value)
})

test('the boundary accepts only fixture IDs and operation capabilities', async (t) => {
  const calls = []
  const adapter = setup(t, {
    preview: async (operation) => { calls.push(operation); return digest },
  })
  const previews = { grab: 'video', filmstrip: 'video', waveform: 'short', thumbnail: 'video' }
  for (const [operation, assetId] of Object.entries(previews)) {
    assert.deepEqual(await adapter.run({ operation, assetId }), { backend: 'ts', value: digest })
  }
  for (const request of [
    null, 'probe', [], {}, { ...probe, operation: 'toString' }, { ...probe, operation: 'analysis' },
    ...['../short', '/tmp/short', 'C:\\short', 'short/fixture.wav', 'short\0', 'symlink'].map((assetId) => ({
      ...probe, assetId,
    })),
    ...['path', 'outputPath', 'argv', 'env', 'cwd', 'executable', 'wav', 'revision'].map((key) => ({
      ...probe, [key]: '/tmp/ignored',
    })),
    { operation: 'grab', assetId: 'short' },
    { operation: 'waveform', assetId: 'video' },
  ]) await assert.rejects(adapter.run(request), code('invalid'))
  assert.deepEqual(calls, Object.keys(previews))
  assert.throws(() => adapter.setProject('alpha\n', 1), code('invalid'))
  const unsafe = setup(t, { preview: async () => ({ outputPath: '/tmp/would-be-output' }) })
  await assert.rejects(unsafe.run({ operation: 'grab', assetId: 'video' }), code('unsafe-output'))
  const malformed = setup(t, { preview: async () => digest + '\n' })
  await assert.rejects(malformed.run({ operation: 'grab', assetId: 'video' }), code('unsafe-output'))
})

test('the fixed worker rejects executable and release-directory symlinks', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'orbital-adapter-links-'))
  t.after(() => rm(root, { recursive: true }))
  const scripts = join(root, 'scripts/rust/m3')
  const target = join(root, 'rust/target')
  const release = join(target, 'release')
  await mkdir(scripts, { recursive: true })
  await mkdir(release, { recursive: true })
  for (const name of ['adapter-main.mjs', 'fixtures.mjs', 'host.mjs']) {
    await copyFile(new URL(name, import.meta.url), join(scripts, name))
  }
  const { createDevMediaAdapter: create } = await import(pathToFileURL(join(scripts, 'adapter-main.mjs')))
  const executable = join(release, process.platform === 'win32' ? 'orbital-worker.exe' : 'orbital-worker')
  await symlink(workerBinary, executable, 'file')
  async function check(host) {
    const adapter = create({ probe: probeOracle, host })
    adapter.setProject('alpha', 1)
    assert.equal((await adapter.run(probe)).reason, 'unavailable')
    await adapter.close()
  }
  const injectedHost = {
    setProject() {}, run: () => assert.fail('must reject the symlink before spawning'), close() {},
  }
  await check(injectedHost)
  await check()
  await rm(executable)
  if (process.platform !== 'win32') {
    await copyFile(workerBinary, executable)
    const adapter = create({ probe: probeOracle })
    try {
      adapter.setProject('alpha', 1)
      const first = await adapter.run(probe)
      assert.equal(first.backend, 'native')
      await rename(executable, executable + '.original')
      await symlink(workerBinary, executable, 'file')
      adapter.setProject('alpha', 2)
      assert.deepEqual(await adapter.run(probe), first)
    } finally {
      await adapter.close()
    }
    await check()
  }
  await rm(release, { recursive: true })
  await symlink(new URL('./', workerBinary), release, 'junction')
  await check(injectedHost)
  await check()
})

test('worker failure falls back once and disables further native attempts', async (t) => {
  let attempts = 0
  const adapter = setup(t, { host: {
    setProject() {},
    async run(request) {
      assert.deepEqual(request, { operation: 'probe', wav: mono })
      attempts++
      throw Object.assign(new Error('crash'), code('crash'))
    },
    close() {},
  } })
  assert.equal((await adapter.run(probe)).reason, 'crash')
  assert.equal((await adapter.run(probe)).backend, 'ts')
  assert.equal(attempts, 1)
})

test('project switch and close discard results and block overlapping work', async (t) => {
  let resolve
  const host = {
    setProject() {},
    run: () => new Promise((done) => { resolve = done }),
    close() {},
  }
  const adapter = setup(t, { host, probe: () => assert.fail('stale native work cannot fall back') })
  const pending = adapter.run(probe)
  await assert.rejects(adapter.run(probe), code('busy'))
  adapter.setProject('beta', 1)
  adapter.setProject('alpha', 1)
  resolve({})
  await assert.rejects(pending, code('stale'))

  const fallback = setup(t, { preview: () => new Promise((done) => { resolve = done }) })
  const operation = { operation: 'waveform', assetId: 'short' }
  const previous = fallback.run(operation)
  fallback.setProject('alpha', 2)
  resolve(digest)
  await assert.rejects(previous, code('stale'))
  const closing = fallback.run(operation)
  await fallback.close()
  resolve(digest)
  await assert.rejects(closing, code('stale'))
})

test('renderer bundle uses the existing handlers and thumbnail implementation', async () => {
  const { metafile } = await bundleRenderer()
  for (const operation of ['grab', 'filmstrip', 'waveform']) {
    assert(Object.hasOwn(metafile.inputs, `apps/web/src/dapi/handlers/${operation}.ts`))
  }
  assert(Object.hasOwn(metafile.inputs, 'packages/assets/src/derive/thumbnail.ts'))
})

test('Electron entry completes evaluation before readiness and exits after reporting', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'orbital-adapter-entry-'))
  t.after(() => rm(dir, { recursive: true }))
  const electron = join(dir, 'node_modules/electron')
  await mkdir(electron, { recursive: true })
  await writeFile(join(electron, 'package.json'), '{"type":"module","exports":"./index.mjs"}')
  await writeFile(join(electron, 'index.mjs'), `
    import { EventEmitter } from 'node:events'
    export const app = new EventEmitter()
    app.whenReady = () => new Promise((resolve) => app.once('ready', resolve))
    app.exit = (status) => { process.exitCode = status }
    app.on('window-all-closed', () => {
      if (app.listenerCount('window-all-closed') === 1) process.exit(2)
    })
  `)
  const runner = pathToFileURL(join(await realpath(dir), 'runner.mjs'))
  writeElectronEntry(dir, runner)
  const run = () => spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs'
    import { app } from 'electron'
    const { main } = JSON.parse(readFileSync('package.json', 'utf8'))
    await import('./' + main)
    app.emit('ready')
  `], { cwd: dir, env: {}, encoding: 'utf8', timeout: 5000 })

  await writeFile(runner, `
    import { app } from 'electron'
    export async function runElectron(scratch) {
      await app.whenReady()
      app.emit('window-all-closed')
      return { scratch: scratch.href }
    }
  `)
  const success = run()
  assert.ifError(success.error)
  assert.equal(success.status, 0, success.stderr)
  assert.equal(JSON.parse(success.stdout).scratch, new URL('./', runner).href)

  for (const [stage, source] of [
    ['run', 'export async function runElectron() { throw null }'],
    ['startup', 'throw new Error("private import failure")'],
  ]) {
    await writeFile(runner, source)
    const failure = run()
    assert.ifError(failure.error)
    assert.equal(failure.status, 1, failure.stderr)
    assert.equal(failure.stdout, '')
    assert.equal(failure.stderr, `Adapter ${stage} failed\n`)
  }
})
