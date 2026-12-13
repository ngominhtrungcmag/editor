// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { ts, fixtures } from '../../tests/parity/oracle.mjs'
import { createMathBackend } from '../../tests/parity/bridge.mjs'
const start = performance.now()
const api = await import('../../rust/target/parity/orbital_wasm.js')
const bytes = readFileSync('rust/target/parity/orbital_wasm_bg.wasm')
const { memory } = api.initSync({ module: bytes })
const coldMs = performance.now() - start
const js = createMathBackend(),
  rust = createMathBackend()
await rust.init(true, async () => ({ api, build: 'parity' }))
const results = []
for (const n of [1, 100, 1000, 10000]) {
  const loops = Math.ceil(100000 / n)
  const input = Float64Array.from(
    Array.from({ length: n }, (_, i) => fixtures[11 + (i % 1000)].input).flat(),
  )
  const output = new Float64Array(6 * n)
  const kernel = () => {
    let sum = 0
    for (let k = 0; k < loops; k++)
      for (let i = 0; i < input.length; i += 9) {
        sum += ts.compose2D(
          input[i],
          input[i + 1],
          input[i + 2],
          input[i + 3],
          input[i + 4],
          input[i + 5],
          input[i + 6],
          input[i + 7],
          input[i + 8],
        ).e
      }
    return sum
  }
  const adapter = (backend) => {
    let sum = 0
    for (let i = 0; i < loops; i++) {
      backend.compose2DBatch(input, output)
      sum += output[4]
    }
    return sum
  }
  const tests = {
    tsKernel: kernel,
    wasmKernel: () => api.kernel(input, loops),
    ts: () => adapter(js),
    wasm: () => adapter(rust),
    copy: () => {
      for (let i = 0; i < loops; i++) output.set(api.copy_batch(input))
      return output[0]
    },
  }
  const samples = {}
  for (let i = 0; i < 23; i++) {
    const order = Object.keys(tests)
    if (i % 2) order.reverse()
    const sums = {}
    for (const name of order) {
      const t = performance.now()
      sums[name] = tests[name]()
      const ms = (performance.now() - t) / loops
      if (i >= 3) (samples[name] ??= []).push(ms)
    }
    assert.equal(sums.copy, input[0])
    for (const [a, b] of [
      ['tsKernel', 'wasmKernel'],
      ['ts', 'wasm'],
    ])
      assert(Math.abs(sums[a] - sums[b]) <= 1e-9 * (1 + Math.abs(sums[a])))
    assert.equal(rust.diagnostics().state, 'active')
  }
  const summary = {}
  for (const [name, values] of Object.entries(samples)) {
    const sorted = values.toSorted((a, b) => a - b)
    summary[name] = {
      min: sorted[0],
      median: (sorted[9] + sorted[10]) / 2,
      p95: sorted[18],
      max: sorted[19],
    }
  }
  results.push({
    n,
    loops,
    summary,
    samples,
    rss: process.memoryUsage().rss,
    wasmHeap: memory.buffer.byteLength,
  })
}
console.log(
  JSON.stringify({
    sha: execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim(),
    node: process.version,
    coldMs,
    results,
  }),
)
