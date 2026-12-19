// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import test from 'node:test'
import { blob, checkInputs, hash, matchGolden, stats } from '../../scripts/benchmarks/m2-contract.mjs'

const path = 'packages/runtime/src/systems/transform.ts'
const preserved = 'packages/reconciler/src/document.ts'
const head = blob(Buffer.from('HEAD bytes'))
const entry = (contents, revision = head) => {
  const bytes = Buffer.from(contents)
  return { sha256: hash(bytes), blob: blob(bytes), head: revision }
}
const original = { [path]: entry('HEAD bytes'), [preserved]: entry('dirty M1.5 bytes') }
const changed = { ...original, [path]: entry('new bytes') }

test('M2 overrides only explicitly hash-pinned edits off HEAD, preserving dirty inputs', () => {
  checkInputs(original, changed, { [path]: changed[path].blob })
  assert.throws(() => checkInputs(original, changed, {}), /outside the allowlist/)
  assert.throws(() => checkInputs(original, changed, { [path]: head }), /candidate blob mismatch/)
  assert.throws(() => checkInputs(original, original, { [path]: head }), /unnecessary override/)
  assert.throws(() => checkInputs(original, changed, { [path]: changed[path].blob, unused: head }), /unused override/)
  assert.throws(() => checkInputs(original, { ...changed, 'extra.ts': entry('extra') }, {}), /graph changed/)
  const changedDirty = { ...original, [preserved]: entry('new reconciler bytes') }
  assert.throws(() => checkInputs(original, changedDirty, { [preserved]: changedDirty[preserved].blob }), /not the HEAD blob/)
})

test('M2 parity rejects a missing, changed or extra checkpoint', () => {
  const expected = { rows: [[1, 2], [3]], frames: ['old', 'new'] }
  matchGolden(expected, structuredClone(expected), 'same')
  assert.throws(() => matchGolden(expected, { ...expected, rows: [[2, 1], [3]] }, 'order'), /order \/ rows/)
  assert.throws(() => matchGolden(expected, { ...expected, frames: ['new', 'old'] }, 'frames'), /frames \/ frames/)
  assert.throws(() => matchGolden(expected, { rows: expected.rows }, 'missing'), /golden fields/)
  assert.throws(() => matchGolden(expected, { ...expected, extra: true }, 'extra'), /golden fields/)
  assert.throws(() => matchGolden(undefined, expected, 'missing'), /missing golden/)
})

test('M2 tail statistics retain all measured samples and report supported quantiles', () => {
  assert.deepEqual(stats([3, 1, 2, 4]), { n: 4, median: 2.5, p95: null, p99: null })
  assert.deepEqual(stats(Array.from({ length: 20 }, (_, i) => i + 1)), { n: 20, median: 10.5, p95: 19, p99: null })
  assert.deepEqual(stats(Array.from({ length: 100 }, (_, i) => i + 1)), { n: 100, median: 50.5, p95: 95, p99: 99 })
  assert.throws(() => stats([NaN]))
})
