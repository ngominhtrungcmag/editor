// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { arch, homedir, platform, release, tmpdir } from 'node:os'
import { delimiter, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import electron from 'electron'
import { createPilot } from './gpu.mjs'
import { staticKootaAccessors } from './koota-static.mjs'
import { encodeScene, UnsupportedScene } from './scene.mjs'
import { createTextPilot, openTextGpu } from './text-gpu.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const source = 'scripts/rust/m4/'
const args = process.argv.slice(2)
assert(args.length === 0 || (args.length === 1 && args[0] === '--test-only'),
  'Usage: node scripts/rust/m4/text-test.mjs [--test-only]')
const testOnly = args[0] === '--test-only'
const dir = mkdtempSync(join(tmpdir(), 'orbital-m4-text-'))
const toolchain = '1.99.0'
const bindgenVersion = 'wasm-bindgen 0.2.117'
const env = {
  ...process.env,
  PATH: [join(homedir(), '.cargo', 'bin'), process.env.PATH].join(delimiter),
  CARGO_TARGET_DIR: join(dir, 'cargo'),
}
const run = (file, args, cwd = root) => execFileSync(file, args, {
  cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 120_000,
})
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function contracts(wasm) {
  assert.equal(wasm.abi_version(), 1)
  const valid = {
    version: 1, width: 63, height: 32, timing: { frame: 5, fps: 30 }, capabilities: ['solid', 'source-over'], assets: [],
    nodes: [{
      id: 'rect', order: 0, kind: 'rect', transform: [1, 0, 0, 1, 8, 8], timing: { start: 0, end: 6 },
      opacity: 0.5, clips: [], text: null, size: [16, 16], stroke: null, fill: { kind: 'solid', rgba: [1, 0, 0, 1] },
    }],
  }
  const { input } = encodeScene(valid)
  assert.equal(wasm.tessellate(input).length, 36)
  input[0] = 3
  assert.throws(() => wasm.tessellate(input), (error) => error === 'unsupported shape')
  const text = structuredClone(valid)
  text.nodes.push({ ...text.nodes[0], id: 'text', order: 1, kind: 'text', text: 'Tiếng Việt 👩🏽‍💻' })
  assert.throws(() => encodeScene(text), (error) => error instanceof UnsupportedScene && error.message === 'text')

  const pixels = new Uint8Array([41, 58, 67, 255])
  const fallback = (scene) => { assert.equal(scene, text); return pixels }
  const cannotInitialize = () => assert.fail('unsupported scene initialized a backend')
  const rust = createPilot({ loadWasm: cannotInitialize, openGpu: cannotInitialize, fallback })
  assert.deepEqual(await rust(text), { arm: 'canvas', reason: 'unsupported', pixels })

  const fixture = { supported: true, canvas: () => pixels, rasterize: () => pixels }
  const reject = createTextPilot(cannotInitialize)
  assert.equal((await reject(fixture, false)).reason, 'font-loading')
  const unsupported = await reject({ ...fixture, supported: false }, true)
  assert.equal(unsupported.reason, 'unsupported')
  assert.equal(unsupported.pixels, pixels)
  assert.equal((await createTextPilot(() => openTextGpu({}))(fixture, true)).reason, 'gpu-unavailable')

  let lose
  let finish
  let started
  let draws = 0
  const lost = new Promise((resolve) => { lose = resolve })
  const inFlight = new Promise((resolve) => { finish = resolve })
  const drawing = new Promise((resolve) => { started = resolve })
  const pilot = createTextPilot(() => ({
    lost,
    draw() { draws++; started(); return inFlight },
  }))
  const attempt = pilot(fixture, true)
  await drawing
  lose()
  finish({ pixels: new Uint8Array([0]), stages: {} })
  for (const result of [await attempt, await pilot(fixture, true)]) {
    assert.equal(result.arm, 'canvas')
    assert.equal(result.reason, 'device-lost')
    assert.equal(result.pixels, pixels)
  }
  assert.equal(draws, 1)
  const failure = createTextPilot(() => ({
    lost: new Promise(() => {}),
    draw() { throw new Error('forced submission failure') },
  }))
  assert.equal((await failure(fixture, true)).reason, 'render-failed')
  assert.equal((await failure(fixture, true)).pixels, pixels)
  return { rustShapeRecords: 'PASS', rustText: 'unsupported', fallbackContracts: 'PASS' }
}

const evidence = {
  schema: 1,
  status: 'HOLD',
  platform: { os: platform(), release: release(), arch: arch(), node: process.version },
}
try {
  assert.equal(run('wasm-bindgen', ['--version']).trim(), bindgenVersion)
  run('rustup', ['run', toolchain, 'cargo', 'build', '--offline', '--release', '--locked',
    '--target', 'wasm32-unknown-unknown', '-p', 'orbital-render'], join(root, 'rust'))
  run('wasm-bindgen', ['--target', 'web', '--omit-default-module-path', '--out-dir', dir,
    join(env.CARGO_TARGET_DIR, 'wasm32-unknown-unknown/release/orbital_render.wasm')])
  const module = join(dir, 'orbital_render.mjs')
  const bytes = readFileSync(join(dir, 'orbital_render_bg.wasm'))
  writeFileSync(module, readFileSync(join(dir, 'orbital_render.js')))
  assert(WebAssembly.validate(bytes))
  const wasm = await import(pathToFileURL(module).href)
  await wasm.default({ module_or_path: bytes })
  evidence.contracts = await contracts(wasm)

  const fontFolder = 'apps/web/src/assets/fonts/'
  const fontFiles = ['Inter-VariableFont_opsz,wght.ttf', 'Inter-Italic-VariableFont_opsz,wght.ttf']
    .map((name) => fontFolder + name)
  const browserFile = join(dir, 'browser.js')
  const browser = await build({
    absWorkingDir: root, entryPoints: [source + 'text-browser.mjs'], outfile: browserFile,
    bundle: true, format: 'esm', platform: 'browser', conditions: ['browser', 'production'],
    loader: { '.ttf': 'binary' }, metafile: true,
    alias: {
      // Use the isolated tree's sources even when node_modules is a symlink
      // to the original checkout with npm workspace symlinks of its own.
      ...Object.fromEntries(['runtime', 'reconciler', 'assets', 'jsx'].map((pkg) =>
        ['@diffusionstudio/' + pkg, join(root, 'packages', pkg, 'src/index.ts')])),
      'text-font-regular': join(root, fontFiles[0]),
      'text-font-italic': join(root, fontFiles[1]),
    },
    plugins: [staticKootaAccessors],
  })
  const script = readFileSync(browserFile)
  assert(!/\bnew Function\(/.test(script.toString()), 'pilot bundle contains dynamic Function code generation')
  for (const pkg of ['runtime', 'reconciler']) {
    assert(Object.keys(browser.metafile.inputs).includes('packages/' + pkg + '/src/index.ts'), 'oracle bundle escaped mirror')
  }
  const main = join(dir, 'main.cjs')
  await build({
    absWorkingDir: root, entryPoints: [source + 'electron.mjs'], outfile: main,
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'],
  })
  const inputs = [
    'package-lock.json', 'rust/Cargo.toml', 'rust/Cargo.lock', 'rust/rust-toolchain.toml',
    'rust/crates/orbital-render/Cargo.toml', 'rust/crates/orbital-render/src/lib.rs',
    ...['text-test', 'electron', 'koota-static'].map((name) => source + name + '.mjs'),
    ...Object.keys(browser.metafile.inputs).filter((path) => !relative(root, resolve(root, path)).startsWith('..')),
  ]
  evidence.provenance = {
    toolchain, bindgenVersion,
    inputs: Object.fromEntries([...new Set(inputs)].sort().map((path) => [
      path, hash(path.startsWith('(disabled):') ? path : readFileSync(join(root, path))),
    ])),
    wasm: { bytes: bytes.length, sha256: hash(bytes) },
    fonts: {
      license: 'SIL Open Font License 1.1', copyright: 'Copyright 2016 The Inter Project Authors',
      version: '4.001;git-66647c0bb',
      files: Object.fromEntries(fontFiles.map((path) => [path, hash(readFileSync(join(root, path)))])),
    },
    browserBundle: hash(script), electronBundle: hash(readFileSync(main)),
  }
  writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'">
<script type="module" src="./browser.js"></script>`)
  if (testOnly) {
    evidence.status = 'PASS'
    evidence.scope = 'Rust, fallback contracts and bundle only'
  } else {
    const { ELECTRON_RUN_AS_NODE, ELECTRON_DISABLE_SANDBOX, ...electronEnv } = env
    const result = spawnSync(electron, [main], { env: electronEnv, encoding: 'utf8', timeout: 120_000 })
    const output = join(dir, 'result.json')
    if (result.status === 0 && existsSync(output)) Object.assign(evidence, JSON.parse(readFileSync(output, 'utf8')))
    else {
      evidence.error = 'Electron did not return a result'
      evidence.launch = { status: result.status, signal: result.signal, error: result.error?.message,
        stderr: result.stderr?.trim().replaceAll(dir, '<pilot>') }
    }
  }
} catch (error) {
  evidence.error = error.stack ?? String(error)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(JSON.stringify(evidence, null, 2))
if (evidence.status !== 'PASS') process.exitCode = 1
