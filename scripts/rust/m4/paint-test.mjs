// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { arch, homedir, platform, release, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { staticKootaAccessors } from './koota-static.mjs'
import { UnsupportedScene } from './scene.mjs'
import { encodePaintScene, paintCapabilities, paintFloats } from './paint-scene.mjs'
import { createPaintPilot } from './paint-gpu.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const source = dirname(fileURLToPath(import.meta.url))
const rust = join(root, 'rust')
const args = process.argv.slice(2)
assert(args.length === 0 || args.length === 1 && args[0] === '--contracts',
  'Usage: node scripts/rust/m4/paint-test.mjs [--contracts]')
const contractsOnly = args[0] === '--contracts'
const scratch = mkdtempSync(join(tmpdir(), 'orbital-m4-paint-'))
const toolchain = '1.99.0'
const bindgenVersion = 'wasm-bindgen 0.2.117'
const env = { ...process.env, PATH: [join(homedir(), '.cargo', 'bin'), process.env.PATH].join(delimiter) }
const run = (file, args, cwd = root) => execFileSync(file, args, {
  cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
})
const hash = (data) => createHash('sha256').update(data).digest('hex')

const identity = [1, 0, 0, 1, 0, 0]
const rect = () => ({
  id: 'rect', order: 0, kind: 'rect', transform: identity.slice(), size: [36, 32],
  timing: { start: 0, end: 6 }, opacity: 0.5, clips: [], text: null, mask: null, blend: 'inherit',
  fill: { kind: 'linear', opacity: 0.8, line: [1, 2, 30, 6], stops: [[0, 1, 0, 0, 0.5], [1, 0, 1, 0, 1]] },
  stroke: { kind: 'angular', opacity: 1, width: 2, ellipse: [12, 0, 0, 17, 18, 16],
    stops: [[0, 0, 0, 1, 1], [0.4, 1, 0, 0, 0.4], [1, 0, 0, 1, 1]] },
})
const scene = () => ({
  version: 2, width: 65, height: 45, timing: { frame: 5, fps: 30 }, capabilities: [...paintCapabilities], assets: [], nodes: [rect()],
})

async function contracts(wasm) {
  const valid = scene()
  const encoded = encodePaintScene(valid)
  const vertices = wasm.tessellate(encoded.input)
  assert.equal(vertices.length, (2 + 8) * 18)
  assert.equal(encoded.table[1], Math.fround(0.4))
  assert.equal(encoded.table[paintFloats], 3)
  assert.deepEqual(Array.from(vertices.filter((_, i) => i % 6 === 2)),
    [...Array(6).fill(1 / 256), ...Array(24).fill(2 / 256)])

  const batch = scene()
  batch.nodes = Array.from({ length: 128 }, (_, order) => ({ ...rect(), order, id: 'rect-' + order }))
  const full = wasm.tessellate(encodePaintScene(batch).input)
  assert.equal(full.length, 128 * vertices.length)
  assert.equal(full.at(-4), 1)
  const expired = scene()
  expired.timing.frame = 6
  assert.equal(wasm.tessellate(encodePaintScene(expired).input).length, 0)

  const image = scene()
  image.assets = [{ id: 'asset', width: 1, height: 1, rgba: new Uint8Array([238, 123, 45, 128]) }]
  image.nodes[0].size = [1, 1]
  image.nodes[0].fill = { kind: 'image', asset: 'asset', opacity: 1 }
  image.nodes[0].stroke = null
  assert.equal(encodePaintScene(image).images[0], 0x802d7bee)

  const rejected = [
    (s) => { s.version = 1 },
    (s) => { s.capabilities.pop() },
    (s) => { s.assets.push({ id: 'x', width: 129, height: 1, rgba: new Uint8Array(516) }) },
    (s) => { s.nodes[0].size = [, 10] },
    (s) => { s.nodes[0].fill.line = [0, 0, 0, 0] },
    (s) => { s.nodes[0].stroke.ellipse[0] = Infinity },
    (s) => { s.nodes[0].fill.stops[1][0] = 0 },
    (s) => { s.nodes[0].fill.stops.length = 9 },
    (s) => { s.nodes[0].fill.opacity = -1 },
    (s) => { s.nodes[0].fill.blend = 'multiply' },
    (s) => { s.nodes[0].blend = 'multiply' },
    (s) => { s.nodes[0].clips = Array(9).fill({ size: [10, 10], transform: identity }) },
    (s) => { s.nodes[0].clips = [{ size: [10, 10], transform: [0, 0, 0, 0, 0, 0] }] },
    (s) => { s.nodes[0].mask = { size: [10, 10], transform: identity } },
    (s) => { s.nodes[0].text = 'unsupported even if inactive'; s.timing.frame = 6 },
    (s) => { s.nodes = [...batch.nodes, rect()] },
  ]
  let fallbackScene
  const pixels = new Uint8Array([17, 23, 41, 255])
  const fallback = (actual) => { fallbackScene = actual; return pixels }
  let draws = 0
  let fail = false
  let lose
  const lost = new Promise((resolve) => { lose = resolve })
  const openGpu = () => ({
    lost,
    draw() { draws++; if (fail) throw new Error('forced submission failure'); return pixels },
  })
  const pilot = createPaintPilot({ loadWasm: () => wasm, openGpu, fallback })
  for (const mutate of rejected) {
    const bad = scene()
    mutate(bad)
    assert.throws(() => encodePaintScene(bad), UnsupportedScene)
    assert.deepEqual(await pilot(bad), { arm: 'canvas', reason: 'unsupported', pixels })
    assert.equal(fallbackScene, bad)
  }
  const unsupportedGeometry = scene()
  const { size, ...path } = unsupportedGeometry.nodes[0]
  unsupportedGeometry.nodes[0] = { ...path, kind: 'path', points: [[0, 0], [6, 6], [0, 6], [6, 0]] }
  assert.equal((await pilot(unsupportedGeometry)).reason, 'unsupported')
  assert.equal(draws, 0)
  assert.equal((await pilot(valid)).arm, 'gpu')
  fail = true
  assert.equal((await pilot(valid)).reason, 'render-failed')
  assert.equal((await pilot(valid)).reason, 'render-failed')
  assert.equal(draws, 2)

  const unavailable = createPaintPilot({ loadWasm: () => wasm, openGpu: () => { throw new Error('adapter') }, fallback })
  assert.equal((await unavailable(valid)).reason, 'gpu-unavailable')
  const missing = createPaintPilot({ loadWasm: () => ({}), openGpu: () => assert.fail('opened GPU without WASM'), fallback })
  assert.equal((await missing(valid)).reason, 'wasm-unavailable')
  let ready
  let finish
  const drawing = new Promise((resolve) => { ready = resolve })
  const inFlight = new Promise((resolve) => { finish = resolve })
  const loss = createPaintPilot({ loadWasm: () => wasm, openGpu: () => ({
    lost, draw() { ready(); return inFlight },
  }), fallback })
  const pending = loss(valid)
  await drawing
  assert.equal((await loss(valid)).reason, 'busy')
  lose()
  finish(pixels)
  assert.equal((await pending).reason, 'device-lost')
  assert.equal((await loss(valid)).reason, 'device-lost')
}

const evidence = { schema: 1, status: 'HOLD', platform: { os: platform(), release: release(), arch: arch(), node: process.version } }
try {
  assert.equal(run('wasm-bindgen', ['--version']).trim(), bindgenVersion)
  const target = join(scratch, 'target')
  run('rustup', ['run', toolchain, 'cargo', 'build', '--offline', '--release', '--locked',
    '--target', 'wasm32-unknown-unknown', '--target-dir', target, '-p', 'orbital-render'], rust)
  run('wasm-bindgen', ['--target', 'web', '--omit-default-module-path', '--out-dir', scratch,
    join(target, 'wasm32-unknown-unknown/release/orbital_render.wasm')])
  const modulePath = join(scratch, 'orbital_render.mjs')
  const bytesPath = join(scratch, 'orbital_render_bg.wasm')
  writeFileSync(modulePath, readFileSync(join(scratch, 'orbital_render.js')))
  const bytes = readFileSync(bytesPath)
  assert(WebAssembly.validate(bytes))
  const wasm = await import(pathToFileURL(modulePath).href)
  await wasm.default({ module_or_path: bytes })
  assert.equal(wasm.abi_version(), 1)
  await contracts(wasm)
  evidence.contracts = 'PASS'

  const files = [
    'package-lock.json', 'rust/Cargo.toml', 'rust/Cargo.lock', 'rust/rust-toolchain.toml',
    'rust/crates/orbital-render/Cargo.toml', 'rust/crates/orbital-render/src/lib.rs',
    ...['paint-test', 'paint-scene', 'paint-gpu', 'paint-fixtures', 'paint-browser', 'scene', 'electron', 'koota-static']
      .map((name) => 'scripts/rust/m4/' + name + '.mjs'),
    'packages/runtime/src/systems/render.ts', 'packages/runtime/src/systems/gradients.ts', 'packages/reconciler/src/document.ts',
  ]
  evidence.provenance = {
    checkoutHead: run('git', ['rev-parse', 'HEAD']).trim(),
    pilotBase: 'c04e3806d82163461129bb76059016d69296dbc0', toolchain, bindgenVersion,
    inputs: Object.fromEntries(files.map((path) => [path, hash(readFileSync(join(root, path)))])),
    wasm: { bytes: bytes.length, sha256: hash(bytes) },
  }
  const browserPath = join(scratch, 'browser.js')
  const workspaces = ['runtime', 'reconciler', 'assets', 'jsx'].map((name) =>
    ['@diffusionstudio/' + name, join(root, 'packages', name, 'src/index.ts')])
  await build({
    absWorkingDir: root, entryPoints: [join(source, 'paint-browser.mjs')], outfile: browserPath,
    bundle: true, format: 'esm', platform: 'browser', conditions: ['browser', 'production'],
    alias: { ...Object.fromEntries(workspaces), 'm4-wasm': modulePath, 'm4-wasm-bytes': bytesPath },
    loader: { '.wasm': 'binary' }, plugins: [staticKootaAccessors],
  })
  const script = readFileSync(browserPath, 'utf8')
  assert(!/\bnew Function\(/.test(script), 'pilot bundle contains dynamic Function code generation')
  evidence.provenance.browserBundle = hash(script)
  const main = join(scratch, 'main.cjs')
  await build({
    absWorkingDir: root, entryPoints: [join(source, 'electron.mjs')], outfile: main,
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'],
  })
  evidence.provenance.electronBundle = hash(readFileSync(main))
  if (contractsOnly) {
    evidence.status = 'PASS'
    evidence.mode = 'contracts-and-bundle'
  } else {
    writeFileSync(join(scratch, 'index.html'), `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'">
<script type="module" src="./browser.js"></script>`)
    const { default: electron } = await import('electron')
    const { ELECTRON_RUN_AS_NODE, ELECTRON_DISABLE_SANDBOX, ...electronEnv } = env
    const result = spawnSync(electron, [main], { env: electronEnv, encoding: 'utf8', timeout: 180000 })
    const resultPath = join(scratch, 'result.json')
    if (result.status === 0 && existsSync(resultPath)) {
      Object.assign(evidence, JSON.parse(readFileSync(resultPath, 'utf8')))
    } else {
      evidence.error = 'Electron did not return a result'
      evidence.launch = { status: result.status, signal: result.signal, error: result.error?.message,
        stderr: result.stderr?.trim().replaceAll(scratch, '<pilot>') }
    }
  }
} catch (error) {
  evidence.error = error.stack ?? String(error)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
console.log(JSON.stringify(evidence, null, 2))
if (evidence.status !== 'PASS') process.exitCode = 1
