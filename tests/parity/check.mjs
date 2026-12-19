// SPDX-License-Identifier: MPL-2.0
import { fixtures } from './oracle.mjs'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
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
const waveformJs = buildSync({
  stdin: {
    contents: readFileSync('packages/runtime/src/media/transcode.ts', 'utf8') +
      '\nexport { AudioSampleSink, InputAudioTrack, downsampleAudio };',
    loader: 'ts',
    resolveDir: 'packages/runtime/src/media',
  },
  bundle: true,
  format: 'esm',
  write: false,
}).outputFiles[0].text
const { AudioSampleSink, InputAudioTrack, downsampleAudio, findSilentSpans } = await import(
  'data:text/javascript;base64,' + Buffer.from(waveformJs).toString('base64')
)
const waveforms = [
  [[], 0],
  [[], 5],
  [[13, 255, 13], 0],
  [[12, 13, 0], 0],
  [[12], 5],
  [[12, 12], 5],
  [[12, 13, 11, 12, 13, 0, 12, 12], 4],
  [[12, 13, 11, 12, 13, 0, 12, 12], 7],
  [[12, 13, 11, 12, 13, 0, 12, 12], 10],
]
const byteSamples = Float32Array.from({ length: 256 }, (_, byte) => ((byte + 0.5) / 255) ** 2)
const peakCases = [
  { channels: 1, sampleRate: 8, rate: 3, blocks: [[], [0.1, -0.81], [0.01, 1.5, 0.01], [0.3, -0.0625]] },
  { channels: 2, sampleRate: 11, rate: 4, blocks: [[0, -0.16], [0.36, 0, -0.81, 0.25], [0, -Infinity, 0.2, 0.3, 0.5, -0.64]] },
  { channels: 2, sampleRate: 3, rate: 5, blocks: [[0.25, 0, 1, -0.1], [0.8, 0, 0, 0.36], [-1.25, 0]] },
  { channels: 1, sampleRate: 2, rate: 1, blocks: Array.from(byteSamples).flatMap((value) => [[value], [0]]) },
  { channels: 1, sampleRate: 5, rate: 2, blocks: [] },
]

async function samplePeaks({ channels, sampleRate, rate }, blocks, reducePeaks) {
  const track = Object.create(InputAudioTrack.prototype, { sampleRate: { value: sampleRate } })
  const original = AudioSampleSink.prototype.samples
  let copied = 0
  let closed = 0
  AudioSampleSink.prototype.samples = async function* () {
    for (const block of blocks) {
      yield {
        numberOfChannels: channels,
        allocationSize: () => block.length * Float32Array.BYTES_PER_ELEMENT,
        copyTo: (out) => { copied++; out.set(block) },
        close: () => { closed++ },
      }
    }
  }
  try {
    const peaks = await downsampleAudio(track, { peaksPerSecond: rate, reducePeaks })
    assert.equal(copied, blocks.length)
    assert.equal(closed, blocks.length)
    return peaks
  } finally {
    AudioSampleSink.prototype.samples = original
  }
}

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
  for (const [values, rate] of waveforms) {
    const peaks = Uint8ClampedArray.from(values)
    const expected = findSilentSpans(peaks, rate)
    assert.deepEqual(
      api.scan_silence(peaks, 12, Math.round(0.4 * rate)),
      Uint32Array.from(expected.flatMap(({ start, end }) => [start, end])),
      `silence scan at ${rate} peaks/s for [${values}]`,
    )
  }
  assert.deepEqual(api.reduce_peak_bytes(byteSamples, 1, 0, 1), Uint8Array.from(byteSamples, (_, byte) => byte))
  assert.throws(() => api.reduce_peak_bytes(Float32Array.of(1, NaN), 1, 0, 2), /NaN in peak block/)
  assert(Number.isNaN(api.reduce_peaks(Float32Array.of(1, NaN), 1, 0, 2)[0]))
  for (const kernel of [api.reduce_peak_bytes, api.reduce_peaks]) {
    assert.throws(() => kernel(Float32Array.of(1), 2, 0, 1), /peak block layout/)
    assert.throws(() => kernel(Float32Array.of(1, 1), 1, 0, 2 ** -21), /peak block range/)
    for (const fixture of peakCases) {
      const unsplit = [fixture.blocks.flat()]
      const expected = await samplePeaks(fixture, unsplit)
      for (const blocks of [fixture.blocks, unsplit]) {
        const offsets = []
        const actual = await samplePeaks(fixture, blocks, (...args) => {
          const result = kernel(...args)
          offsets.push(args[2])
          return result
        })
        let frameOffset = 0
        const expectedOffsets = []
        for (const block of blocks) {
          if (block.length) expectedOffsets.push(frameOffset)
          frameOffset += block.length / fixture.channels
        }
        assert.deepEqual(offsets, expectedOffsets)
        assert.deepEqual(actual, expected)
      }
    }
  }

  const fixture = peakCases[0]
  const expected = await samplePeaks(fixture, fixture.blocks)
  for (const [kernel, fail] of [
    [api.reduce_peak_bytes, () => { throw new WebAssembly.RuntimeError('trap') }],
    [api.reduce_peak_bytes, () => Uint8Array.of(1)],
    [api.reduce_peak_bytes, () => Uint8ClampedArray.of(1, 2)],
    [api.reduce_peaks, () => Float64Array.of(0.5, -1)],
  ]) {
    let calls = 0
    const reduce = (...args) => ++calls === 2 ? fail() : kernel(...args)
    assert.deepEqual(await samplePeaks(fixture, fixture.blocks, reduce), expected)
    assert.deepEqual(await samplePeaks(fixture, fixture.blocks, reduce), expected)
    assert.equal(calls, 2)
  }
  const nanBlocks = [fixture.blocks[1], [0.01, NaN], [0.64, 0.25, 0.25]]
  let nanCalls = 0
  const reduce = (...args) => { nanCalls++; return api.reduce_peak_bytes(...args) }
  assert.deepEqual(await samplePeaks(fixture, nanBlocks, reduce), await samplePeaks(fixture, nanBlocks))
  assert.equal(nanCalls, 2)
}
console.log('WASM parity', fixtures.length)
console.log('Waveform WASM parity', waveforms.length, 'silence cases and', peakCases.length, 'peak cases')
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
