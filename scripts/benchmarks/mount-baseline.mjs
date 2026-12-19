// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const baselineSha = '70204ee674e6110e811f9e8369691f08cd60a622'
const file = 'packages/reconciler/src/document.ts'
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd()

export function mountBaseline() {
  assert.equal(git('rev-parse', baselineSha + '^{commit}'), baselineSha)
  const ref = baselineSha + ':' + file
  const original = execFileSync('git', ['show', ref])
  const candidate = readFileSync(file)
  assert.notDeepEqual(candidate, original)
  const blob = (data) => createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex')
  assert.equal(blob(original), git('rev-parse', ref))
  return {
    provenance: { baselineSha, candidateHead: git('rev-parse', 'HEAD'), file,
      baselineBlob: blob(original), candidateBlob: blob(candidate) },
    plugin: {
      name: 'verified-mount-baseline',
      setup(build) {
        let loads = 0
        build.onLoad({ filter: /\/packages\/reconciler\/src\/document\.ts$/ }, () => {
          loads++
          return { contents: original, loader: 'ts' }
        })
        build.onEnd(({ errors }) => {
          if (!errors.length) assert.equal(loads, 1, 'baseline override must apply exactly once')
        })
      },
    },
  }
}

export function verifyMountInputs(file, main, candidate, baseline) {
  const inputs = ({ metafile }) => Object.keys(metafile.inputs).sort()
  if (baseline) assert.deepEqual(inputs(baseline), inputs(candidate))
  const production = [...new Set([main, candidate].flatMap(inputs))]
    .filter((path) => /^(apps|packages)\//.test(path) && !path.includes('/node_modules/')).sort()
  assert(production.includes(file))
  assert.deepEqual(
    git('ls-tree', '-r', '--name-only', baselineSha, '--', ...production).split('\n').sort(),
    production,
    'all bundled production inputs must exist in baseline',
  )
  assert.equal(git('diff', '--name-only', baselineSha, '--', ...production), file,
    'only the reconciler document may differ in the tested production graph')
  return production.length
}
