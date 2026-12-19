// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { build } from 'esbuild'
import electron from 'electron'
import { blob, hash } from './m2-contract.mjs'

const { values } = parseArgs({ options: {
  baseline: { type: 'boolean' }, 'build-only': { type: 'boolean' }, output: { type: 'string' },
  reference: { type: 'string' },
} })
assert(values['build-only'] || values.output, 'pass --output PATH or --build-only')
const root = fileURLToPath(new URL('../../', import.meta.url))
const output = values.output && resolve(values.output)
const referencePath = values.reference ? resolve(values.reference) : join(root, 'docs/rust-migration/m2-baseline.json')
process.chdir(root)

const documentPath = 'packages/reconciler/src/document.ts'
const documentBlob = '0287cdb2672a01c1d14d9ef9e0236ec543c78cac'
const pointerPath = 'apps/web/src/engine/timeline/pointer.ts'
const dir = mkdtempSync(resolve('scripts/benchmarks/.m2-lifecycle-'))
const evidence = { status: 'FAIL', schema: 2, mode: values.baseline ? 'baseline' : 'candidate', provenance: {
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  bundles: {}, inputs: {},
} }
try {
  const referenceBytes = readFileSync(referencePath)
  const reference = JSON.parse(referenceBytes)
  assert(reference.schema === 1 && reference.mode === 'baseline' && reference.status === 'PASS' &&
    reference.smoke === false, 'expected passing post-M1.5 M2 freeze')
  const frozen = reference.provenance.inputs
  assert.equal(reference.provenance.head, evidence.provenance.head, 'HEAD changed after freeze')
  assert.equal(frozen[documentPath]?.blob, documentBlob, 'reference must be post-M1.5')
  assert.equal(blob(readFileSync(documentPath)), documentBlob, 'working tree must preserve post-M1.5')
  const baselinePointer = execFileSync('git', ['show', 'HEAD:' + pointerPath])
  const baselinePointerBlob = blob(baselinePointer)
  assert.equal(frozen[pointerPath]?.head, baselinePointerBlob, 'reference pointer HEAD mismatch')
  assert.equal(frozen[pointerPath]?.blob, baselinePointerBlob, 'reference pointer blob mismatch')
  evidence.provenance.referenceSha256 = hash(referenceBytes)
  evidence.provenance.baselinePointerBlob = baselinePointerBlob
  let pointerLoads = 0
  const baselinePlugin = { name: 'm2-lifecycle-baseline', setup(buildApi) {
    buildApi.onLoad({ filter: /[/\\]pointer\.ts$/ }, ({ path }) => {
      if (path !== resolve(pointerPath)) return
      pointerLoads++
      return { contents: baselinePointer.toString('utf8'), loader: 'ts' }
    })
  } }
  const shared = { bundle: true, minify: true, keepNames: true, metafile: true }
  const bundles = await Promise.all([
    build({ ...shared, entryPoints: ['scripts/benchmarks/m2-lifecycle-renderer.js'],
      outfile: join(dir, 'renderer.js'), platform: 'browser', format: 'esm', target: 'chrome130',
      conditions: ['browser', 'production'], loader: { '.png': 'binary' },
      plugins: values.baseline ? [baselinePlugin] : [],
      alias: { '@': resolve('apps/web/src'), '@desktop': resolve('apps/desktop/src') } }),
    build({ ...shared, entryPoints: ['scripts/benchmarks/m2-lifecycle-main.js'],
      outfile: join(dir, 'main.cjs'), platform: 'node', format: 'cjs',
      external: ['electron', 'esbuild', '@babel/core', '@babel/preset-typescript', 'babel-preset-solid'] }),
  ])
  assert.equal(pointerLoads, values.baseline ? 1 : 0, 'baseline pointer substitution count')
  const inputs = new Set(['scripts/benchmarks/m2-lifecycle.mjs', 'package-lock.json', documentPath])
  for (const bundle of bundles) {
    for (const path of Object.keys(bundle.metafile.inputs)) inputs.add(path)
  }
  evidence.provenance.inputs = Object.fromEntries([...inputs].sort().map((path) => [
    path, blob(path === pointerPath && values.baseline ? baselinePointer :
      path.startsWith('(disabled):') ? Buffer.from(path) : readFileSync(path)),
  ]))
  assert(evidence.provenance.inputs[pointerPath], 'pointer missing from lifecycle graph')
  for (const [path, id] of Object.entries(evidence.provenance.inputs)) {
    if (path.startsWith('scripts/benchmarks/') || (path === pointerPath && !values.baseline)) continue
    assert.equal(id, frozen[path]?.blob, 'lifecycle input differs from post-M1.5 freeze: ' + path)
  }
  const html = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:">
<style>body { margin: 0; } #viewport { width: 1440px; height: 1510px; }
[data-timeline-layers-viewport] { position: absolute; left: -500px; height: 1510px; overflow: hidden; }
[data-timeline-layers] { height: 500000px; } #stage { position: absolute; left: 900px; pointer-events: none; }</style>
<canvas id="stage" width="640" height="360"></canvas>
<div data-timeline-layers-viewport><div data-timeline-layers></div></div>
<div id="viewport"><canvas id="timeline-canvas"></canvas></div>
<script type="module" src="renderer.js"></script>`
  writeFileSync(join(dir, 'index.html'), html)
  for (const file of ['main.cjs', 'renderer.js', 'index.html']) {
    evidence.provenance.bundles[file] = hash(readFileSync(join(dir, file)))
  }
  if (values['build-only']) {
    evidence.status = 'BUILD_ONLY'
    console.log('M2 lifecycle bundles built.')
  } else {
    writeFileSync(join(dir, 'evidence.json'), JSON.stringify(evidence))
    const result = spawnSync(electron, [join(dir, 'main.cjs')], { stdio: 'inherit', timeout: 600000 })
    Object.assign(evidence, JSON.parse(readFileSync(join(dir, 'evidence.json'), 'utf8')))
    if (result.error) throw result.error
    assert.equal(result.status, 0, 'Electron lifecycle smoke failed')
    assert.equal(evidence.status, 'PASS')
  }
} catch (error) {
  evidence.status = 'FAIL'
  evidence.runnerError = error.message
  throw error
} finally {
  try {
    if (output) writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
