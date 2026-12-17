// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { arch, homedir, platform, release, tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import electron from 'electron'
import { createPilot, openBrowserGpu } from './gpu.mjs'
import { staticKootaAccessors } from './koota-static.mjs'
import { encodeScene, UnsupportedScene } from './scene.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const source = dirname(fileURLToPath(import.meta.url))
const rust = join(root, 'rust')
const report = resolve(root, 'docs/rust-migration/m4-bench.json')
const args = process.argv.slice(2)
assert(args.length === 0 || (args.length === 1 && args[0] === '--record'), 'Usage: node scripts/rust/m4/test.mjs [--record]')
const record = args[0] === '--record'
const dir = mkdtempSync(join(tmpdir(), 'orbital-m4-'))
const toolchain = '1.99.0'
const bindgenVersion = 'wasm-bindgen 0.2.117'
const env = { ...process.env, PATH: [join(homedir(), '.cargo', 'bin'), process.env.PATH].join(delimiter) }
const run = (file, args, cwd = root) => execFileSync(file, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const hash = (data) => createHash('sha256').update(data).digest('hex')

function scene() {
  return {
    version: 1, width: 63, height: 32, timing: { frame: 5, fps: 30 }, capabilities: ['solid', 'source-over'], assets: [],
    nodes: [{
      id: 'rect', order: 0, kind: 'rect', transform: [1, 0, 0, 1, 8, 8], timing: { start: 0, end: 6 },
      opacity: 0.5, clips: [], text: null, size: [16, 16], stroke: null, fill: { kind: 'solid', rgba: [1, 0, 0, 1] },
    }],
  }
}

async function contracts(wasm) {
  const sample = scene()
  const triangleList = wasm.tessellate(encodeScene(sample).input)
  assert.deepEqual(Array.from(triangleList.slice(0, 6)), [8, 8, 0.5, 0, 0, 0.5])
  assert.equal(triangleList.length, 36)
  const expired = scene()
  expired.timing.frame = 6
  assert.equal(wasm.tessellate(encodeScene(expired).input).length, 0)
  const curved = scene()
  Object.assign(curved.nodes[0], {
    kind: 'ellipse', size: [69, 55], stroke: { kind: 'solid', rgba: [1, 0, 0, 0.8], width: 2 },
  })
  assert.equal(wasm.tessellate(encodeScene(curved).input).length, (126 + 256) * 18)
  const rejected = [
    (s) => { s.version++ },
    (s) => { s.assets.push('asset') },
    (s) => { s.nodes[0].clips.push('clip') },
    (s) => { s.nodes[0].text = 'text' },
    (s) => { s.nodes[0].kind = 'video' },
    (s) => { s.nodes[0].fill.kind = 'gradient' },
    (s) => { s.nodes[0].effect = 'blur' },
    (s) => { s.nodes.push({ ...s.nodes[0], order: 1 }) },
    (s) => { s.nodes[0].order = 9 },
    (s) => { s.nodes[0].transform[0] = Infinity },
    (s) => { s.nodes[0].transform[0] = 0 },
    (s) => { s.nodes[0].timing.end = 0 },
    (s) => { s.nodes[0].size = [, 20] },
  ]
  const pixels = new Uint8Array([37])
  let canvasCount = 0
  let canvasScene
  const fallback = (actualScene) => {
    assert(actualScene)
    canvasScene = actualScene
    canvasCount++
    return pixels
  }
  const missing = createPilot({
    loadWasm: () => import(pathToFileURL(join(dir, 'missing.mjs')).href),
    openGpu: () => assert.fail('must not request a device'), fallback,
  })
  for (const mutate of rejected) {
    const s = scene()
    mutate(s)
    assert.throws(() => encodeScene(s), UnsupportedScene)
    assert.deepEqual(await missing(s), { arm: 'canvas', reason: 'unsupported', pixels })
  }
  assert.equal(canvasCount, rejected.length)
  assert.equal((await missing(sample)).reason, 'wasm-unavailable')
  assert.equal((await missing(sample)).reason, 'wasm-unavailable')
  const noGpu = createPilot({ loadWasm: () => wasm, openGpu: () => openBrowserGpu({}), fallback })
  assert.equal((await noGpu(sample)).reason, 'gpu-unavailable')

  let lose
  let fail = false
  let draws = 0
  const lost = new Promise((resolve) => { lose = resolve })
  const pilot = createPilot({ loadWasm: () => wasm, fallback, openGpu: () => ({
    lost,
    async draw() {
      draws++
      if (fail) throw new Error('forced submission failure')
      return pixels
    },
  }) })
  const crossed = scene()
  Object.assign(crossed.nodes[0], { kind: 'path', points: [[0, 0], [5, 5], [0, 5], [5, 0]] })
  delete crossed.nodes[0].size
  assert.deepEqual(await pilot(crossed), { arm: 'canvas', reason: 'unsupported', pixels })
  const sheared = scene()
  sheared.nodes.push({ ...curved.nodes[0], id: 'sheared', order: 1, size: [400, 400],
    transform: [1, 0, 1, 0.25, 0, 0], stroke: null })
  const beforeShear = canvasCount
  assert.deepEqual(await pilot(sheared), { arm: 'canvas', reason: 'unsupported', pixels })
  assert.equal(canvasScene, sheared)
  assert.equal(canvasCount, beforeShear + 1)
  assert.equal(draws, 0)
  assert.equal((await pilot(sample)).arm, 'gpu')
  fail = true
  assert.equal((await pilot(sample)).reason, 'render-failed')
  assert.equal((await pilot(sample)).reason, 'render-failed')
  assert.equal(draws, 2)

  let finish
  const inFlight = new Promise((resolve) => { finish = resolve })
  let started
  const drawing = new Promise((resolve) => { started = resolve })
  const withLoss = createPilot({ loadWasm: () => wasm, fallback, openGpu: () => ({
    lost,
    draw() { started(); return inFlight },
  }) })
  const attempt = withLoss(sample)
  await drawing
  lose()
  finish(pixels)
  assert.equal((await attempt).reason, 'device-lost')
  assert.equal((await withLoss(sample)).reason, 'device-lost')
  console.log('M4 release WASM and fallback contracts passed')
}

const evidence = { schema: 1, status: 'HOLD', platform: { os: platform(), release: release(), arch: arch(), node: process.version } }
try {
  assert.equal(run('wasm-bindgen', ['--version']).trim(), bindgenVersion)
  run('rustup', ['run', toolchain, 'cargo', 'build', '--release', '--locked', '--target', 'wasm32-unknown-unknown', '-p', 'orbital-render'], rust)
  run('wasm-bindgen', ['--target', 'web', '--omit-default-module-path', '--out-dir', dir,
    join(rust, 'target/wasm32-unknown-unknown/release/orbital_render.wasm')])
  const module = join(dir, 'orbital_render.mjs')
  const bytesPath = join(dir, 'orbital_render_bg.wasm')
  writeFileSync(module, readFileSync(join(dir, 'orbital_render.js')))
  const bytes = readFileSync(bytesPath)
  assert(WebAssembly.validate(bytes))
  const wasm = await import(pathToFileURL(module).href)
  await wasm.default({ module_or_path: bytes })
  assert.equal(wasm.abi_version(), 1)
  await contracts(wasm)
  evidence.contracts = 'PASS'
  const inputs = [
    'package-lock.json', 'rust/Cargo.toml', 'rust/Cargo.lock', 'rust/rust-toolchain.toml',
    'rust/crates/orbital-render/Cargo.toml', 'rust/crates/orbital-render/src/lib.rs',
    ...['test', 'scene', 'gpu', 'fixtures', 'browser', 'electron', 'koota-static'].map((name) => 'scripts/rust/m4/' + name + '.mjs'),
    'packages/runtime/src/systems/render.ts', 'packages/reconciler/src/document.ts',
  ]
  evidence.provenance = {
    head: run('git', ['rev-parse', 'HEAD']).trim(), toolchain, bindgenVersion,
    inputs: Object.fromEntries(inputs.map((path) => [path, hash(readFileSync(join(root, path)))])),
    wasm: { bytes: bytes.length, sha256: hash(bytes) },
  }
  const browser = await build({
    absWorkingDir: root, entryPoints: [join(source, 'browser.mjs')], outfile: join(dir, 'browser.js'),
    bundle: true, format: 'esm', platform: 'browser', conditions: ['browser', 'production'],
    alias: { 'm4-wasm': module, 'm4-wasm-bytes': bytesPath }, loader: { '.wasm': 'binary' },
    plugins: [staticKootaAccessors],
  })
  assert.equal(browser.errors.length, 0)
  const script = readFileSync(join(dir, 'browser.js'), 'utf8')
  assert(!/\bnew Function\(/.test(script), 'pilot bundle contains dynamic Function code generation')
  evidence.provenance.browserBundle = hash(script)
  await build({
    absWorkingDir: root, entryPoints: [join(source, 'electron.mjs')], outfile: join(dir, 'main.cjs'),
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'],
  })
  writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'">
<script type="module" src="./browser.js"></script>`)
  // Do not inherit any Electron switch that disables Chromium's sandbox.
  const { ELECTRON_RUN_AS_NODE, ELECTRON_DISABLE_SANDBOX, ...electronEnv } = env
  const result = spawnSync(electron, [join(dir, 'main.cjs')], { env: electronEnv, encoding: 'utf8', timeout: 90000 })
  const resultPath = join(dir, 'result.json')
  if (result.status === 0 && existsSync(resultPath)) {
    Object.assign(evidence, JSON.parse(readFileSync(resultPath, 'utf8')))
  } else {
    evidence.error = 'Electron did not return a result'
    evidence.launch = { status: result.status, signal: result.signal, error: result.error?.message,
      stderr: result.stderr?.trim().replaceAll(dir, '<pilot>') }
  }
} catch (error) {
  evidence.error = error.stack ?? String(error)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
const json = JSON.stringify(evidence, null, 2)
if (record) writeFileSync(report, json + '\n')
console.log(json)
if (evidence.status !== 'PASS') process.exitCode = 1
