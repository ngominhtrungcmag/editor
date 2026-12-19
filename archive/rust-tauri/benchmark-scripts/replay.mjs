// SPDX-License-Identifier: MPL-2.0
import { build } from 'esbuild'
import electron from 'electron'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { expandedFixtures, fixtures, scalingFixture } from './corpus.mjs'
import { mountBaseline, verifyMountInputs } from './mount-baseline.mjs'
import { mountProbe } from './mount-probe.mjs'
assert.deepEqual(
  fixtures.map((f) => f.manifest),
  JSON.parse(readFileSync(new URL('manifest.json', import.meta.url))),
)
const [mode, ...extra] = process.argv.slice(2)
const profile = mode === '--mount-profile'
const gate = mode === '--mount-gate'
const reload = mode === '--mount-reload'
const scale = mode === '--mount-scale'
assert((mode === undefined || mode === '--mount-baseline' || profile || gate || reload) && !extra.length ||
  scale && extra.length === 1 && ['2000', '5000'].includes(extra[0]),
  'expected --mount-baseline, --mount-profile, --mount-gate, --mount-reload, --mount-scale 2000|5000 or no arguments')
if (profile) {
  const baseline = JSON.parse(readFileSync('docs/rust-migration/m15-baseline.json'))
  assert.equal(baseline.runs.length, 77)
  assert.equal(baseline.reloads.length, 77)
}
const dir = mkdtempSync('scripts/benchmarks/.run-')
try {
  const release = gate || reload || scale
  const baseline = release ? mountBaseline() : undefined
  const inputs = scale ? [scalingFixture(Number(extra[0]))] : mode ? expandedFixtures : fixtures
  writeFileSync(dir + '/input.json', JSON.stringify(inputs))
  writeFileSync(
    dir + '/index.html',
    '<!doctype html><script type="module" src="renderer.js"></script>',
  )
  const builds = {}
  for (const name of ['renderer', 'main', ...(gate ? ['baseline'] : []), ...(profile ? ['counts', 'skip-equal'] : [])]) {
    const main = name === 'main'
    const probe = name === 'counts' || name === 'skip-equal'
    if (probe || name === 'baseline') {
      writeFileSync(dir + '/' + name + '.html',
        '<!doctype html><script type="module" src="' + name + '.js"></script>')
    }
    builds[name] = await build({
      entryPoints: ['scripts/benchmarks/' + (main ? 'main.js' : 'renderer.js')],
      bundle: true,
      platform: main ? 'node' : 'browser',
      format: main ? 'cjs' : 'esm',
      minify: true,
      keepNames: true,
      metafile: release,
      sourcemap: profile && name === 'renderer' ? 'external' : false,
      outfile: dir + '/' + name + (main ? '.cjs' : '.js'),
      define: { __MOUNT_PROFILE__: JSON.stringify(profile) },
      plugins: probe ? [mountProbe(name)] : name === 'baseline' ? [baseline.plugin] : [],
      loader: { '.png': 'binary' },
      external: main
        ? [
            'electron',
            'esbuild',
            '@babel/core',
            '@babel/preset-typescript',
            'babel-preset-solid',
          ]
        : [],
    })
  }
  if (release) {
    const productionInputs = verifyMountInputs(baseline.provenance.file, builds.main, builds.renderer, builds.baseline)
    const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
    const files = ['main.cjs', 'renderer.js', ...(gate ? ['baseline.js'] : [])]
    writeFileSync(dir + '/provenance.json', JSON.stringify({
      ...baseline.provenance,
      productionInputs,
      build: { bundle: true, minify: true, keepNames: true, mountProfile: false },
      packageLockSha256: sha256('package-lock.json'),
      bundles: Object.fromEntries(files.map((file) => [file, sha256(dir + '/' + file)])),
      launcherNode: process.version,
    }))
  }
  const result = spawnSync(electron, [dir + '/main.cjs', ...(mode ? [mode] : [])], {
    stdio: 'inherit',
    timeout: release ? 1500000 : profile ? 850000 : 600000,
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `Electron replay failed (exit ${result.status}, signal ${result.signal})`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
