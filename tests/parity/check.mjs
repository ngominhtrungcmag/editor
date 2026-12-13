// SPDX-License-Identifier: MPL-2.0
import { fixtures } from './oracle.mjs'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import * as wasm from '../../rust/target/parity/orbital_wasm.js'
import { readFileSync } from 'node:fs'
import init, * as production from '../../packages/rust-bridge/generated/loader.js'
import { createMathBackend } from './bridge.mjs'
const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim()
function compare(actual, expected, input, label) {
  assert.equal(actual.length, expected.length)
  expected.forEach((e, i) => {
    const a = actual[i]
    if (Object.is(e, a)) return
    if (
      Number.isFinite(e) &&
      Number.isFinite(a) &&
      !(e === 0 && a === 0) &&
      Math.abs(a - e) <= 1e-9 + 1e-9 * Math.abs(e)
    )
      return
    throw Error(
      `${label} ${sha} seed 1729 input ${input} column ${i}: ${Object.is(a, -0) ? '-0' : a} != ${Object.is(e, -0) ? '-0' : e}`,
    )
  })
}
const bytes = execFileSync(
  'rustup',
  [
    'run',
    '1.99.0',
    'cargo',
    'run',
    '--release',
    '--locked',
    '--example',
    'oracle',
  ],
  { cwd: 'rust', input: new Float64Array(fixtures.flatMap((f) => f.input)) },
)
const native = new Float64Array(Uint8Array.from(bytes).buffer)
let offset = 0
for (const { input, expected } of fixtures) {
  compare(
    native.subarray(offset, offset + expected.length),
    expected,
    input,
    'native',
  )
  offset += expected.length
}
assert.equal(native.length, offset)
console.log('Native parity', fixtures.length)
const bytesWasm = readFileSync('rust/target/parity/orbital_wasm_bg.wasm')
wasm.initSync({ module: bytesWasm })
assert.equal(wasm.abi_version(), 1)
for (const { input, expected } of fixtures)
  compare(wasm.probe(Float64Array.from(input)), expected, input, 'wasm')
const batch = Float64Array.from(fixtures.flatMap((f) => f.input))
const bounds = fixtures.map((f) => [...f.expected.slice(9, 15), 8, 5])
await init()
assert.equal(production.abi_version(), 1)
assert(!('probe' in production))
for (const api of [wasm, production]) {
  for (const [label, result, width, from] of [
    ['compose', api.compose_batch(batch), 6, 9],
    ['bounds', api.bounds_batch(Float64Array.from(bounds.flat())), 4, -10],
  ]) {
    assert.equal(result.length, width * fixtures.length)
    fixtures.forEach(({ input, expected }, i) =>
      compare(
        result.subarray(i * width, (i + 1) * width),
        expected.slice(from, from + width),
        input,
        label,
      ),
    )
  }
  assert.throws(() => api.compose_batch(new Float64Array(8)))
  assert.throws(() => api.bounds_batch(new Float64Array(9)))
}
console.log('WASM parity', fixtures.length)
const input = new Float64Array([2, 3, 0, 1, 1, 0, 0, 0, 0])
function check(math) {
  const out = new Float64Array(6)
  math.compose2DBatch(input, out)
  assert.deepEqual([...out], [1, 0, 0, 1, 2, 3])
  const bounds = new Float64Array(4)
  math.transformedAabbBatch(new Float64Array([...out, 2, 3]), bounds)
  assert.deepEqual([...bounds], [2, 3, 4, 6])
}
for (const [name, load, reason] of [
  ['off', () => assert.fail(), 'off'],
  ['missing', () => import('./does-not-exist.js'), 'load'],
  ['corrupt', () => WebAssembly.instantiate(bytesWasm.slice(0, 20)), 'load'],
  ['incompatible', () => ({ api: { ...wasm, abi_version: () => 2 } }), 'abi'],
  [
    'wrong length',
    () => ({ api: { ...wasm, compose_batch: () => new Float64Array(1) } }),
    'shape',
  ],
  ['valid', () => ({ api: wasm }), 'ready'],
  [
    'trap',
    () => ({
      api: { ...wasm, compose_batch: () => wasm.probe(new Float64Array(1)) },
    }),
    'trap',
  ],
]) {
  const math = createMathBackend()
  const pending = math.init(name !== 'off', load)
  check(math)
  await pending
  assert.throws(() => math.compose2DBatch(input, input), RangeError)
  assert.throws(
    () => math.compose2DBatch(input, new Float64Array(5)),
    RangeError,
  )
  check(math)
  check(math)
  assert.equal(math.diagnostics().reason, reason, name)
  assert.equal(
    math.diagnostics().fallbacks,
    ['off', 'ready'].includes(reason) ? 0 : 1,
  )
}
const unsupported = createMathBackend()
const original = globalThis.WebAssembly
try {
  globalThis.WebAssembly = undefined
  await unsupported.init(true, () => assert.fail())
  check(unsupported)
  assert.equal(unsupported.diagnostics().state, 'unsupported')
} finally {
  globalThis.WebAssembly = original
}
console.log('Fallback checks passed')
