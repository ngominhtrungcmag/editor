// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import electron from 'electron'
import { fixtures } from './corpus.mjs'

assert.equal(process.argv.length, 2, 'Usage: node scripts/benchmarks/oxide-local.mjs')
const root = fileURLToPath(new URL('../../', import.meta.url))
const hasWaveformWasm = existsSync(join(root, 'packages/rust-bridge/generated/loader.js'))
const waveformSeam = {
  name: 'oxide-waveform-shadow',
  setup(build) {
    build.onLoad({ filter: /[\\/]runtime[\\/]src[\\/]media[\\/]transcode\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, 'utf8')
      const call = 'downsampleAudio(audioTrack, { peaksPerSecond, range: [windowStart, windowStart + duration], reducePeaks: options?.reducePeaks })'
      assert.equal(source.split(call).length, 2, 'Expected one runtime waveform sampler call')
      return { loader: 'ts', contents: source.replace(call,
        `(globalThis.oxideLongPeaks?.({ peaksPerSecond, range: [windowStart, windowStart + duration] }) ?? ${call})`) }
    })
  },
}
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orbital-oxide-local-')))
try {
  for (const path of ['node_modules', 'packages', 'apps', 'package-lock.json']) {
    symlinkSync(join(root, path), join(dir, path))
  }
  mkdirSync(join(dir, 'fixture'))
  const { source, asset } = fixtures[0]
  writeFileSync(join(dir, 'fixture/index.tsx'), source)
  writeFileSync(join(dir, 'fixture/dot.svg'), asset)
  for (const [name, platform, format, extension] of [
    ['main', 'node', 'cjs', 'cjs'], ['renderer', 'browser', 'esm', 'js'],
  ]) {
    await build({
      absWorkingDir: root,
      entryPoints: ['scripts/benchmarks/oxide-' + name + '.js'],
      bundle: true, platform, format,
      outfile: join(dir, name + '.' + extension),
      external: name === 'main' ? ['electron', 'esbuild', '@babel/core', '@babel/preset-typescript', 'babel-preset-solid'] : [],
      loader: { '.png': 'binary' },
      define: { OXIDE_WAVEFORM_WASM: JSON.stringify(hasWaveformWasm) },
      plugins: name === 'renderer' ? [waveformSeam] : [],
    })
  }
  // The upstream harness resolves its worker relative to itself and builds it offline.
  // Give it its own target so an existing build or another worker stays untouched.
  for (const path of [
    'rust/Cargo.toml', 'rust/Cargo.lock', 'rust/rust-toolchain.toml', 'rust/crates',
    ...['stream-test', 'stream-host', 'fixtures', 'oracle', 'adapter-main', 'host'].map((name) => 'scripts/rust/m3/' + name + '.mjs'),
  ]) {
    cpSync(join(root, path), join(dir, path), { recursive: true })
  }
  const pcm = JSON.parse(execFileSync(process.execPath, ['scripts/rust/m3/stream-test.mjs', '--bench'], {
    cwd: dir, encoding: 'utf8', timeout: 90_000,
    env: { ...process.env, CARGO_TARGET_DIR: join(dir, 'rust/target') },
  }))
  for (const name of ['short', 'long']) {
    const { bytes, raw, nativeMs, typescriptMs } = pcm[name]
    assert.equal(raw.length, name === 'short' ? 20 : 3)
    assert.equal(new Set(raw.map((pair) => pair.resultSha256)).size, 1)
    console.log(JSON.stringify({ pcm: name, bytes, pairs: raw.length, nativeMs, typescriptMs,
      paritySha256: raw[0].resultSha256 }))
  }
  const stagedModule = (name) => import(pathToFileURL(join(dir, 'scripts/rust/m3', name + '.mjs')))
  const { createDevMediaAdapter } = await stagedModule('adapter-main')
  const { probeOracle } = await stagedModule('oracle')
  const off = createDevMediaAdapter({ probe: probeOracle, host: null })
  const unavailable = createDevMediaAdapter({
    probe: probeOracle,
    host: { setProject() {}, close() {}, run: () => assert.fail('probe worker should be unavailable') },
  })
  try {
    for (const adapter of [off, unavailable]) adapter.setProject('oxide-trial', 1)
    const request = { operation: 'probe', assetId: 'short' }
    const baseline = await off.run(request)
    assert.equal(baseline.backend, 'ts')
    assert.deepEqual(await unavailable.run(request), { ...baseline, reason: 'unavailable' })
    assert.deepEqual(await unavailable.run(request), baseline)
    console.log(JSON.stringify({ probeOff: 'typescript', probeFallback: 'typescript', reason: 'unavailable' }))
  } finally {
    await Promise.all([off.close(), unavailable.close()])
  }
  const started = performance.now()
  execFileSync(electron, [join(dir, 'main.cjs')], {
    cwd: dir, stdio: 'inherit', timeout: 60_000, killSignal: 'SIGKILL',
  })
  console.log(JSON.stringify({ electronLaunchThroughExitMs: performance.now() - started }))

} finally {
  rmSync(dir, { recursive: true, force: true })
}
