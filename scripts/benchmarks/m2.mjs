// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { build } from 'esbuild'
import electron from 'electron'
import { blob, checkInputs, hash, schema } from './m2-contract.mjs'
import { instrument } from './m2-probes.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
process.chdir(root)
const { values } = parseArgs({ options: {
  baseline: { type: 'boolean' }, compare: { type: 'boolean' }, profile: { type: 'boolean' },
  reference: { type: 'string' }, overrides: { type: 'string' },
  smoke: { type: 'boolean' }, 'build-only': { type: 'boolean' },
} })
const modes = ['baseline', 'compare', 'profile'].filter((name) => values[name])
assert.equal(modes.length, 1, 'choose exactly one of --baseline, --profile or --compare')
const [mode] = modes
assert.equal(Boolean(values.reference), mode !== 'baseline', 'profile and compare require --reference')
assert.equal(Boolean(values.overrides), mode === 'compare', 'compare requires --overrides (use {} for A/A)')
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const reference = values.reference && readJson(values.reference)
const overrides = values.overrides ? readJson(values.overrides) : {}
const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value)
assert(isObject(overrides) && Object.values(overrides).every((id) => /^[0-9a-f]{40}$/.test(id)), 'invalid override map')
if (reference) {
  assert(reference.schema === schema && reference.status === 'PASS' && reference.mode === 'baseline', 'invalid baseline evidence')
  assert.equal(reference.smoke, Boolean(values.smoke), 'baseline workload differs')
}
const git = (...args) => execFileSync('git', args)
const head = git('rev-parse', 'HEAD').toString().trim()
if (reference) assert.equal(head, reference.provenance.head, 'HEAD changed after freeze')
const reconciler = 'packages/reconciler/src/document.ts'
assert.equal(blob(readFileSync(reconciler)), '0287cdb2672a01c1d14d9ef9e0236ec543c78cac', 'post-M1.5 reconciler blob required')
const headBlobs = Object.fromEntries(git('ls-tree', '-rz', 'HEAD').toString().split('\0').filter(Boolean).map((entry) => {
  const [meta, file] = entry.split('\t')
  return [file, meta.split(' ')[2]]
}))

const shared = { bundle: true, minify: true, keepNames: true, metafile: true }
const bundles = {}
async function compile(entry, output, extra) {
  const result = await build({ ...shared, entryPoints: [entry], outfile: resolve(dir, output), ...extra })
  bundles[output] = hash(readFileSync(resolve(dir, output)))
  return Object.keys(result.metafile.inputs)
}

const sourceOverrides = new Map()
for (const file of Object.keys(overrides)) {
  assert(Object.hasOwn(reference.provenance.inputs, file), 'unknown override ' + file)
  const baseline = git('show', 'HEAD:' + file)
  assert.equal(blob(baseline), reference.provenance.inputs[file].blob, 'baseline blob mismatch for ' + file)
  assert.equal(blob(readFileSync(file)), overrides[file], 'candidate blob mismatch for ' + file)
  sourceOverrides.set(file, baseline.toString())
}

const loaded = new Set()
function substitutions(arm) {
  return { name: 'm2-source', setup(buildApi) {
    buildApi.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, ({ path }) => {
      const file = relative(root, path)
      const before = arm === 'baseline' && sourceOverrides.get(file)
      if (before !== false && before !== undefined) loaded.add(file)
      if (!before && (arm !== 'counts' || !/^(apps|packages)\//.test(file))) return
      const original = before || readFileSync(path, 'utf8')
      const contents = arm === 'counts' ? instrument(file, original) : original
      if (!before && contents === original) return
      return { contents, loader: file.split('.').at(-1).replace(/^[cm](?=[jt]s$)/, '') }
    })
  } }
}

function workerCode(counts) {
  return `
const m2Post = self.postMessage.bind(self);
const m2Receive = self.onmessage;
let m2Start;
const m2Counts = {};
${counts ? 'globalThis.m2Count = (key, amount = 1) => { m2Counts[key] = (m2Counts[key] ?? 0) + amount; };' : ''}
self.onmessage = (event) => { m2Start = performance.now(); return m2Receive(event); };
self.postMessage = (value, transfer = []) => m2Post({ ...value, workerMs: performance.now() - m2Start${counts ? ', counts: m2Counts' : ''} }, transfer);
m2Post({ ready: true });
`
}

async function browserArm(arm) {
  const options = {
    platform: 'browser', target: 'chrome130', conditions: ['browser', 'production'],
    alias: { '@': resolve('apps/web/src'), '@desktop': resolve('apps/desktop/src') },
    loader: { '.png': 'binary' }, define: { __M2_COUNTS__: String(arm === 'counts') },
    plugins: [substitutions(arm)],
  }
  const input = await compile('scripts/benchmarks/m2-renderer.js', arm + '.js', {
    ...options, format: 'esm', sourcemap: mode === 'profile' ? 'external' : false,
  })
  for (const [kind, entry] of Object.entries({
    waveform: 'packages/assets/src/derive/waveform-worker.ts',
    silence: 'apps/web/src/engine/silence/worker.ts',
  })) {
    input.push(...await compile(entry, arm + '-' + kind + '.js', {
      ...options, format: 'iife', footer: { js: workerCode(arm === 'counts') },
    }))
  }
  writeFileSync(resolve(dir, arm + '.html'), `<!doctype html><html><head>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-eval'; style-src 'unsafe-inline'; worker-src 'self'; img-src data: blob:; media-src blob:">
<style>body { margin: 0; } #viewport { width: 1440px; height: 1510px; }
[data-timeline-layers-viewport] { height: 1510px; overflow: hidden; position: absolute; left: -500px; }
[data-timeline-layers] { height: 500000px; } #stage { position: absolute; left: 900px; width: 680px; height: auto; pointer-events: none; }</style>
</head><body><canvas id="stage"></canvas><div data-timeline-layers-viewport><div data-timeline-layers></div></div>
<div id="viewport"><canvas id="timeline-canvas"></canvas></div><script type="module" src="${arm}.js"></script></body></html>`)
  return [...new Set(input)].sort()
}

const dir = mkdtempSync(resolve('scripts/benchmarks/.m2-'))
try {
  const working = await browserArm(mode === 'compare' ? 'candidate' : 'baseline')
  if (mode === 'compare') {
    assert.deepEqual(await browserArm('baseline'), working, 'baseline and candidate graph differ')
    assert.deepEqual([...loaded].sort(), Object.keys(overrides).sort(), 'all overrides must be bundled')
    for (const name of ['baseline.js', 'baseline-waveform.js', 'baseline-silence.js']) {
      assert.equal(bundles[name], reference.provenance.bundles[name], 'frozen baseline emit changed: ' + name)
    }
  }
  if (mode === 'profile') assert.deepEqual(await browserArm('counts'), working, 'profile graph differs')
  const main = await compile('scripts/benchmarks/m2-main.js', 'main.cjs', {
    platform: 'node', format: 'cjs', external: ['electron', 'esbuild', '@babel/core', '@babel/preset-typescript', 'babel-preset-solid'],
  })
  const graph = [...working, ...main]
  const workspaceManifests = graph
    .filter((file) => /^(apps|packages)\//.test(file) && !file.includes('/node_modules/'))
    .map((file) => file.split('/').slice(0, 2).join('/') + '/package.json')
    .filter((file) => headBlobs[file])
  const inputPaths = [...new Set([...graph, ...workspaceManifests, 'package-lock.json', 'package.json',
    'scripts/benchmarks/m2.mjs', 'scripts/benchmarks/m2-probes.mjs'])].sort()
  const inputs = Object.fromEntries(inputPaths.map((file) => {
    const bytes = file.startsWith('(disabled):') ? Buffer.from(file) : readFileSync(file)
    return [file, { sha256: hash(bytes), blob: blob(bytes), head: headBlobs[file] ?? null }]
  }))
  if (reference) {
    checkInputs(reference.provenance.inputs, inputs, overrides)
    if (mode === 'compare') assert.equal(bundles['main.cjs'], reference.provenance.bundles['main.cjs'], 'frozen release main changed')
  }
  else for (const file of graph) {
    if (/^(apps|packages)\//.test(file) && !file.includes('/node_modules/') && file !== reconciler) {
      assert.equal(inputs[file].blob, inputs[file].head, 'production source changed before freeze: ' + file)
    }
  }
  assert(!working.some((file) => file.includes('rust-bridge') || file === 'apps/web/src/index.tsx'), 'opt-in graph in benchmark')
  const config = { schema, mode, smoke: Boolean(values.smoke), provenance: {
    head, inputs, bundles, overrides, esbuild: shared, launcherNode: process.version,
    referenceSha256: values.reference && hash(readFileSync(values.reference)),
  }, reference: reference ? { golden: reference.golden, environment: reference.environment } : null }
  writeFileSync(resolve(dir, 'm2.json'), JSON.stringify(config))
  if (values['build-only']) console.log(`M2 ${mode} built ${Object.keys(bundles).length} minified bundles from ${inputPaths.length} inputs.`)
  else {
    const result = spawnSync(electron, [resolve(dir, 'main.cjs')], {
      stdio: 'inherit', timeout: 45 * 60 * 1000, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' },
    })
    if (result.error) throw result.error
    assert.equal(result.status, 0, `Electron M2 failed (exit ${result.status}, signal ${result.signal})`)
    const output = readFileSync(resolve(dir, 'result.json'), 'utf8')
    assert.equal(JSON.parse(output).status, 'PASS', 'Electron did not finish the M2 run')
    console.log(output)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
