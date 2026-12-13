// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const schema = 1
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const blob = (bytes) => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')

export function matchGolden(expected, actual, label) {
  assert(expected && actual, 'missing golden ' + label)
  const keys = Object.keys(expected)
  assert.deepEqual(Object.keys(actual).sort(), keys.sort(), 'golden fields for ' + label)
  for (const key of keys) assert.equal(hash(JSON.stringify(actual[key])), hash(JSON.stringify(expected[key])), label + ' / ' + key)
}

export function checkInputs(reference, working, overrides) {
  assert.deepEqual(Object.keys(working).sort(), Object.keys(reference).sort(), 'bundle input graph changed')
  for (const [file, entry] of Object.entries(working)) {
    const saved = reference[file]
    if (Object.hasOwn(overrides, file)) {
      assert.match(file, /^(apps|packages)\/[^:]+\.(ts|tsx|js|mjs)$/)
      assert(saved.head && saved.blob === saved.head, 'baseline is not the HEAD blob for ' + file)
      assert.equal(entry.head, saved.head, 'HEAD changed for ' + file)
      assert.notEqual(entry.blob, saved.blob, 'unnecessary override for ' + file)
      assert.equal(entry.blob, overrides[file], 'candidate blob mismatch for ' + file)
    } else {
      assert.deepEqual(entry, saved, 'input changed outside the allowlist: ' + file)
    }
  }
  for (const file of Object.keys(overrides)) assert(Object.hasOwn(working, file), 'unused override ' + file)
}

export function stats(values) {
  assert(values.length && values.every((value) => Number.isFinite(value) && value >= 0))
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return {
    n: sorted.length,
    median: sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2,
    p95: sorted.length >= 20 ? sorted[Math.ceil(0.95 * sorted.length) - 1] : null,
    p99: sorted.length >= 100 ? sorted[Math.ceil(0.99 * sorted.length) - 1] : null,
  }
}
