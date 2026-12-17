// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { arch, cpus, homedir, platform, release, tmpdir, totalmem } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { armOrder, gpuArms, stats, workloads } from './perf-model.mjs'

const args = process.argv.slice(2)
assert(args.length <= 1 && args.every((arg) => ['--subset', '--check'].includes(arg)),
  'Usage: node scripts/rust/m4/perf-test.mjs [--subset | --check]')
const check = args.includes('--check')
const subset = args.includes('--subset')
const root = fileURLToPath(new URL('../../../', import.meta.url))
const base = 'scripts/rust/m4'
const rust = join(root, 'rust')
const dir = mkdtempSync(join(tmpdir(), 'orbital-m4-perf-'))
const toolchain = '1.99.0'
const bindgen = 'wasm-bindgen 0.2.117'
const env = {
  ...process.env,
  PATH: [join(homedir(), '.cargo', 'bin'), process.env.PATH].filter(Boolean).join(delimiter),
  CARGO_TARGET_DIR: join(dir, 'target'),
}
const run = (file, argv, cwd = root) => execFileSync(file, argv,
  { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const hash = (data) => createHash('sha256').update(data).digest('hex')
const fileHash = (file) => hash(readFileSync(file))
const evidence = {
  schema: 1, status: 'HOLD', mode: check ? 'check' : subset ? 'subset' : 'full',
  host: { os: platform(), release: release(), arch: arch(), node: process.version,
    cpu: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryBytes: totalmem() },
}

try {
  assert.equal(workloads(false).filter(({ height }) => height >= 1080).length, 16)
  assert.equal(workloads(true).length, 3)
  assert.deepEqual(armOrder(gpuArms, 1), ['capture', 'canvas-capture', 'preview', 'canvas'])
  assert.equal(stats([10, 2, 4, 6]).p50, 5)
  assert.equal(stats([10, 2, 4, 6]).p95, 10)
  assert.equal(run('wasm-bindgen', ['--version']).trim(), bindgen)
  run('rustup', ['run', toolchain, 'cargo', 'build', '--offline', '--release', '--locked',
    '--target', 'wasm32-unknown-unknown', '-p', 'orbital-render'], rust)
  run('wasm-bindgen', ['--target', 'web', '--omit-default-module-path', '--out-dir', dir,
    join(env.CARGO_TARGET_DIR, 'wasm32-unknown-unknown/release/orbital_render.wasm')])
  const wasm = join(dir, 'orbital_render_bg.wasm')
  const glue = join(dir, 'orbital_render.mjs')
  writeFileSync(glue, readFileSync(join(dir, 'orbital_render.js')))
  assert(WebAssembly.validate(readFileSync(wasm)))

  const { build } = await import('esbuild')
  const { staticKootaAccessors } = await import('./koota-static.mjs')
  const workspace = Object.fromEntries(['runtime', 'reconciler', 'assets', 'jsx'].map((name) => {
    const folder = join(root, 'packages', name)
    const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
    return ['@diffusionstudio/' + name, join(folder, manifest.exports['.'])]
  }))
  const bundle = join(dir, 'browser.js')
  const built = await build({
    absWorkingDir: root, entryPoints: [base + '/perf-browser.mjs'], outfile: bundle,
    bundle: true, format: 'esm', platform: 'browser', conditions: ['browser', 'production'], metafile: true,
    alias: { ...workspace, 'm4-wasm': glue, 'm4-wasm-bytes': wasm },
    loader: { '.wasm': 'binary' }, plugins: [staticKootaAccessors],
  })
  assert(!/\bnew Function\(/.test(readFileSync(bundle, 'utf8')), 'benchmark bundle contains dynamic Function code generation')
  const main = join(dir, 'main.cjs')
  await build({
    absWorkingDir: root, entryPoints: [base + '/perf-electron.mjs'], outfile: main,
    bundle: true, format: 'cjs', platform: 'node', external: ['electron'],
  })
  const head = spawnSync('git', ['ls-files', '--error-unmatch', 'package-lock.json'], { cwd: root, encoding: 'utf8' })
  const inputs = [
    'package-lock.json', 'rust/Cargo.toml', 'rust/Cargo.lock', 'rust/rust-toolchain.toml',
    'rust/crates/orbital-render/Cargo.toml', 'rust/crates/orbital-render/src/lib.rs',
    ...['perf-test', 'perf-model', 'perf-browser', 'perf-stage', 'perf-gpu', 'perf-electron', 'scene', 'koota-static']
      .map((name) => base + '/' + name + '.mjs'),
    ...Object.keys(built.metafile.inputs).filter((name) => name.startsWith('packages/')),
  ]
  evidence.provenance = {
    head: head.status === 0 ? run('git', ['rev-parse', 'HEAD']).trim() : null,
    toolchain, bindgen,
    inputs: Object.fromEntries([...new Set(inputs)].sort().map((input) => [input, fileHash(join(root, input))])),
    wasm: fileHash(wasm), browserBundle: fileHash(bundle), mainBundle: fileHash(main),
  }
  if (check) {
    const { pathToFileURL } = await import('node:url')
    const { default: init, abi_version } = await import(pathToFileURL(glue).href)
    const instance = await init({ module_or_path: readFileSync(wasm) })
    assert.equal(abi_version(), 1)
    assert(instance.memory instanceof WebAssembly.Memory)
    evidence.status = 'CHECKED'
  } else {
    writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'">
<link rel="stylesheet" href="./style.css">
<script type="module" src="./browser.js"></script>`)
    writeFileSync(join(dir, 'style.css'), `body { margin: 0; height: 100vh; display: grid; place-items: center; background: #182030; }
canvas { display: block; max-width: 100vw; max-height: 100vh; object-fit: contain; }`)
    const { default: electron } = await import('electron')
    const { ELECTRON_RUN_AS_NODE, ELECTRON_DISABLE_SANDBOX, NODE_OPTIONS, ...desktopEnv } = env
    const child = spawnSync(electron, [main, ...(subset ? ['--subset'] : [])], {
      env: desktopEnv, encoding: 'utf8', timeout: subset ? 180_000 : 900_000, killSignal: 'SIGKILL',
    })
    const report = join(dir, 'result.json')
    if (child.status === 0 && existsSync(report)) Object.assign(evidence, JSON.parse(readFileSync(report, 'utf8')))
    else {
      evidence.error = 'Electron did not complete the benchmark'
      evidence.launch = { status: child.status, signal: child.signal, error: child.error?.message }
    }
  }
} catch (error) {
  evidence.error = error instanceof Error ? error.message : String(error)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(JSON.stringify(evidence, null, 2))
if (!['CHECKED', 'COMPLETE'].includes(evidence.status)) process.exitCode = 1
