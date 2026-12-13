// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import electron from 'electron'
import { baselineSha, mountBaseline } from './mount-baseline.mjs'

const args = process.argv.slice(2)
assert(args.length === 0 || (args.length === 1 && args[0] === '--build-only'))
const dir = mkdtempSync(resolve('scripts/benchmarks/.parity-'))
try {
  const { provenance, plugin } = mountBaseline()
  const shared = { bundle: true, minify: true, keepNames: true, metafile: true }
  const renderer = {
    ...shared,
    entryPoints: ['scripts/benchmarks/mount-parity-renderer.js'],
    platform: 'browser',
    format: 'esm',
    alias: { '@': resolve('apps/web/src'), '@desktop': resolve('apps/desktop/src') },
    loader: { '.png': 'binary' },
  }
  const baseline = await build({ ...renderer, outfile: dir + '/baseline.js', plugins: [plugin] })
  const candidate = await build({ ...renderer, outfile: dir + '/candidate.js' })
  const inputs = ({ metafile }) => Object.keys(metafile.inputs).sort()
  assert.deepEqual(inputs(baseline), inputs(candidate))
  const main = await build({
    ...shared, entryPoints: ['scripts/benchmarks/mount-parity-main.js'],
    platform: 'node', format: 'cjs', outfile: dir + '/main.cjs',
    external: ['electron', 'esbuild', '@babel/core', '@babel/preset-typescript', 'babel-preset-solid'],
  })
  const preload = await build({
    ...shared, entryPoints: ['apps/desktop/src/preload.ts'],
    platform: 'node', format: 'cjs', outfile: dir + '/preload.cjs', external: ['electron'],
  })
  const production = [...new Set([baseline, main, preload].flatMap(inputs))]
    .filter((file) => /^(apps|packages)\//.test(file) && !file.includes('/node_modules/')).sort()
  assert(production.includes(provenance.file))
  const tracked = execFileSync('git', ['ls-tree', '-r', '--name-only', baselineSha, '--', ...production], { encoding: 'utf8' })
  assert.deepEqual(tracked.trim().split('\n').sort(), production, 'all bundled production inputs must exist in baseline')
  const changed = execFileSync('git', ['diff', '--name-only', baselineSha, '--', ...production], { encoding: 'utf8' })
  assert.equal(changed.trim(), provenance.file, 'only the reconciler document may differ in the tested production graph')
  assert(!production.includes('apps/web/src/index.tsx') && !production.some((file) => file.includes('rust-bridge')),
    'the opt-in startup and Rust adapter must be outside this replay graph')
  const sha256 = (name) => createHash('sha256').update(readFileSync(dir + '/' + name)).digest('hex')
  // esbuild's metafile verifies source inputs. Hash the emitted arms for provenance.
  for (const name of ['baseline', 'candidate']) {
    writeFileSync(dir + '/' + name + '.html',
      '<!doctype html><script type="module" src="' + name + '.js"></script>')
  }
  copyFileSync('tests/performance/mount-parity.tsx', dir + '/fixture.tsx')
  writeFileSync(dir + '/provenance.json', JSON.stringify({
    ...provenance,
    productionInputs: production.length,
    bundles: Object.fromEntries(['baseline.js', 'candidate.js', 'main.cjs', 'preload.cjs'].map((name) => [name, sha256(name)])),
    minify: shared.minify,
    keepNames: shared.keepNames,
  }))
  if (args.length) console.log('Both parity arms, main and preload bundled successfully.')
  else {
    const result = spawnSync(electron, [dir + '/main.cjs'], { stdio: 'inherit', timeout: 180000 })
    if (result.error) throw result.error
    assert.equal(result.status, 0, `Electron parity failed (exit ${result.status}, signal ${result.signal})`)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
