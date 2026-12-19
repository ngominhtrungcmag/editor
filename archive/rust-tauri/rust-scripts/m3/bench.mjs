// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdtempSync, unlinkSync, rmdirSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMediaHost } from './host.mjs'
import { longWav, mono, stereo } from './fixtures.mjs'
import { analysisOracle, probeOracle } from './oracle.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const target = join(root, 'rust', 'target')
const binary = join(target, 'release', process.platform === 'win32' ? 'orbital-worker.exe' : 'orbital-worker')
const hash = (data) => createHash('sha256').update(data).digest('hex')
const fileHash = (path) => hash(readFileSync(join(root, path)))
const run = (file, args) => execFileSync(file, args, { cwd: root, encoding: 'utf8' }).trim()

function ffprobeComparison(reference) {
  let version
  try {
    version = run('ffprobe', ['-version']).split('\n')
  } catch (error) {
    if (error.code === 'ENOENT') return { available: false }
    throw error
  }
  const dir = mkdtempSync(join(target, 'm3-ffprobe-'))
  const file = join(dir, 'fixture.wav')
  try {
    const fixtures = [mono, stereo].map((wav, i) => {
      writeFileSync(file, wav)
      const { streams: [stream], format } = JSON.parse(run('ffprobe', [
        '-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,channels,duration_ts:format=format_name,duration',
        '-of', 'json', file,
      ]))
      const expected = reference[i]
      assert.equal(format.format_name, 'wav')
      assert.equal(stream.codec_name, 'pcm_s16le')
      assert.equal(Number(stream.sample_rate), expected.sampleRate)
      assert.equal(stream.channels, expected.channels)
      assert.equal(stream.duration_ts, expected.frames)
      assert(Math.abs(Number(format.duration) - expected.duration) <= 0.0000005)
      return { stream, format }
    })
    return { available: true, version: version[0], configuration: version[2], fixtures }
  } finally {
    unlinkSync(file)
    rmdirSync(dir)
  }
}

async function measure(operation) {
  const start = performance.now()
  const value = await operation()
  return { ms: performance.now() - start, value }
}

async function pairs(native, ts, check) {
  const warmups = []
  const raw = []
  for (let i = 0; i < 23; i++) {
    const nativeFirst = i % 2 === 0
    const first = await measure(nativeFirst ? native : ts)
    const second = await measure(nativeFirst ? ts : native)
    const [a, b] = nativeFirst ? [first, second] : [second, first]
    check(a.value, b.value)
    const pair = { first: nativeFirst ? 'native' : 'ts', nativeMs: a.ms, tsMs: b.ms }
    const destination = i < 3 ? warmups : raw
    destination.push(pair)
  }
  function percentiles(key) {
    const sorted = raw.map((pair) => pair[key]).sort((a, b) => a - b)
    return { p50: (sorted[9] + sorted[10]) / 2, p95: sorted[18] }
  }
  return { warmups, raw, nativeMs: percentiles('nativeMs'), tsMs: percentiles('tsMs') }
}

function checkProbe(native, ts) {
  assert.equal(native.format, ts.format)
  assert.equal(native.mimeType, ts.mimeType)
  assert.equal(native.codec, ts.tracks[0].codec)
  assert.equal(native.firstTimestamp, ts.tracks[0].firstTimestamp)
  assert.equal(native.duration, ts.duration)
  assert.equal(native.channels, ts.tracks[0].channels)
  assert.equal(native.sampleRate, ts.tracks[0].sampleRate)
}

const host = createMediaHost()
host.setProject('benchmark', 1)
try {
  const native = (wav) => host.run({ operation: 'probe', wav })
  const coldNative = await measure(() => native(stereo))
  const coldTs = await measure(() => probeOracle(stereo))
  checkProbe(coldNative.value, coldTs.value)
  const probe = await pairs(() => native(stereo), () => probeOracle(stereo), checkProbe)

  const long = longWav()
  const rate = 97
  const analysis = await pairs(
    () => host.run({ operation: 'analysis', wav: long, start: 0, end: 4_000_000, peaksPerSecond: rate }),
    () => analysisOracle(long, rate),
    ({ peaks, silentSpans }, expected) => assert.deepEqual({ peaks, silentSpans }, expected),
  )
  const mediabunny = JSON.parse(readFileSync(join(root, 'node_modules', 'mediabunny', 'package.json')))
  console.log(JSON.stringify({
    baseline: run('git', ['rev-parse', 'HEAD']),
    platform: { os: process.platform, version: release(), arch: process.arch, cpu: cpus()[0]?.model },
    node: process.version,
    cargoToolchain: readFileSync(join(root, 'rust', 'rust-toolchain.toml'), 'utf8').match(/channel = "([^"]+)"/)[1],
    mediabunny: mediabunny.version,
    binarySha256: hash(readFileSync(binary)),
    sourceSha256: Object.fromEntries([
      'rust/Cargo.lock',
      'rust/crates/orbital-worker/src/main.rs',
      'rust/crates/orbital-worker/src/wav.rs',
      'scripts/rust/m3/host.mjs',
      'scripts/rust/m3/fixtures.mjs',
      'scripts/rust/m3/oracle.mjs',
      'scripts/rust/m3/bench.mjs',
      'apps/web/src/dapi/handlers/probe.ts',
      'packages/runtime/src/media/transcode.ts',
    ].map((source) => [source, fileHash(source)])),
    coldProbeMs: { native: coldNative.ms, ts: coldTs.ms },
    probe: { frames: 50200, bytes: stereo.length, sha256: hash(stereo), ...probe },
    analysis: { frames: 4_000_000, bytes: long.length, peaksPerSecond: rate, sha256: hash(long), ...analysis },
    ffprobe: ffprobeComparison([await native(mono), coldNative.value]),
  }, null, 2))
} finally {
  await host.close()
}
