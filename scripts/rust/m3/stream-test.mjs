// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import childProcess, { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, createReadStream, openAsBlob, openSync, readFileSync, writeSync } from 'node:fs'
import { mkdtemp, open, rmdir, unlink, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { cpus, release, totalmem } from 'node:os'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import ts from 'typescript'
import { longWav, makeWav, stereo } from './fixtures.mjs'
import { analysisOracle } from './oracle.mjs'
import { createStreamHost, rangeVersion } from './stream-host.mjs'

const root = new URL('../../../', import.meta.url)
const rust = new URL('rust/', root)
const target = new URL('target/', rust)
const runtimeSource = 'packages/runtime/src/media/transcode.ts'
const mediabunny = JSON.parse(readFileSync(new URL('node_modules/mediabunny/package.json', root))).version
assert.equal(rangeVersion, `mediabunny-${mediabunny}-wav-pcm-v1`)
const args = process.argv.slice(2)
assert(args.length === 0 || (args.length === 1 && ['--long', '--bench'].includes(args[0])))
execFileSync('rustup', ['run', '1.99.0', 'cargo', 'build', '--offline', '--release', '--locked', '--target-dir', fileURLToPath(target), '-p', 'orbital-worker', '--bin', 'stream-wav'], {
  cwd: rust, stdio: ['ignore', 2, 2],
})

const code = (code) => ({ code })
const historyRange = [19547 / 44100, 48325 / 44100]
const historyRate = 73

// Use the waveform timestamp expression directly from the runtime.
const ast = ts.createSourceFile(runtimeSource, readFileSync(new URL(runtimeSource, root), 'utf8'), ts.ScriptTarget.Latest, true)
const waveform = ast.statements.find((statement) => statement.name?.text === 'renderWaveform')
assert(waveform)
const timeExpression = waveform.body.statements.flatMap((stmt) => stmt.declarationList?.declarations ?? [])
  .find((declaration) => declaration.name.getText() === 'silences').initializer.getText()
const oracleSilences = new Function('silentSpans', 'windowStart', 'peaksPerSecond', `return ${timeExpression}`)

async function oracle(wav, peaksPerSecond, range) {
  const result = await analysisOracle(wav, peaksPerSecond, range)
  return { ...result, silences: oracleSilences(result.silentSpans, range?.[0] ?? 0, peaksPerSecond) }
}

async function withFixture(write, run) {
  const dir = await mkdtemp(fileURLToPath(new URL('m3-stream-', target)))
  const path = dir + '/fixture.wav'
  try {
    await write(path)
    const file = await open(path, 'r')
    try {
      return await run(file, path)
    } finally {
      await file.close()
    }
  } finally {
    await unlink(path).catch((error) => { if (error.code !== 'ENOENT') throw error })
    await rmdir(dir)
  }
}

function host(cache) {
  const worker = createStreamHost({ cache })
  worker.setProject('m3-stream', 1)
  return worker
}

async function writeLong(path) {
  const duration = 15 * 60
  const pcm = makeWav({
    channels: 2, sampleRate: 48000, frames: 96000,
    sample: (i, ch) => i < 48000 ? 0 : ch ? i % 32768 : -(i % 32769),
  })
  const header = Buffer.from(pcm.subarray(0, 44))
  const data = pcm.subarray(44)
  header.writeUInt32LE(36 + duration / 2 * data.length, 4)
  header.writeUInt32LE(duration / 2 * data.length, 40)
  const output = await open(path, 'wx', 0o600)
  try {
    for (const buffer of [header, ...Array(duration / 2).fill(data)]) {
      let offset = 0
      while (offset < buffer.length) {
        const { bytesWritten } = await output.write(buffer, offset)
        if (bytesWritten === 0) throw new Error('Unable to write fixture')
        offset += bytesWritten
      }
    }
  } finally {
    await output.close()
  }
}

function registerTests(includeLong) {
  test('production oracle reproduces 48 cropped peaks and 51 seconds-range peaks', async () => {
    const start = 19547
    const cropped = makeWav({
      channels: 2, sampleRate: 44100, frames: 48325 - start,
      sample: (frame, ch) => stereo.readInt16LE(54 + (2 * (start + frame) + ch) * 2),
    })
    const frameCrop = await oracle(cropped, historyRate)
    assert.equal(frameCrop.peaks.length, 48)
    await withFixture((path) => writeFile(path, cropped), async (file) => {
      assert.deepEqual(await host().run({ file, peaksPerSecond: historyRate }), frameCrop)
    })
    const expected = await oracle(stereo, historyRate, historyRange)
    assert.equal(expected.peaks.length, 51)
    await withFixture((path) => writeFile(path, stereo), async (file) => {
      assert.deepEqual(await host().run({ file, peaksPerSecond: historyRate, range: historyRange }), expected)
    })
  })

  test('exact mono/stereo parity at 44.1/48 kHz across seconds and packet edges', async () => {
    const worker = host(false)
    for (const channels of [1, 2]) {
      for (const sampleRate of [44100, 48000]) {
        const wav = makeWav({
          channels, sampleRate, frames: 96001, paddedChunk: true,
          sample: (i, ch) => i % 2048 === 0 ? -32768 : i % 2048 === 2047 && ch === 0 ? 32767 : i % 128,
        })
        const packetEdge = 2048 / sampleRate
        let accumulated = packetEdge
        for (let i = 1; i < 20; i++) accumulated += packetEdge
        const roundedSeekEdge = (sampleRate === 44100 ? 15 : 27) * 2048 / sampleRate
        const ranges = [
          undefined, [1.25 / sampleRate, packetEdge], [packetEdge, 2 * packetEdge],
          [packetEdge + 0.125 / sampleRate, 3 * packetEdge + 0.5 / sampleRate],
          [8 * packetEdge, accumulated], [packetEdge, accumulated],
          [5 * packetEdge, 15 * packetEdge], [packetEdge / 4, packetEdge / 3],
          [90000.5 / sampleRate, 96001 / sampleRate],
          [roundedSeekEdge, roundedSeekEdge + 0.4], [3, 3.1],
        ]
        await withFixture((path) => writeFile(path, wav), async (file) => {
          for (const range of ranges) {
            const peaksPerSecond = 137
            const actual = await worker.run({ file, peaksPerSecond, range })
            assert.deepEqual(actual, await oracle(wav, peaksPerSecond, range), JSON.stringify({ channels, sampleRate, range }))
          }
        })
      }
    }
  })

  test('peak boundaries match division rounding without moving the caller descriptor', async () => {
    const worker = host(false)
    for (const [sampleRate, peaksPerSecond, edge] of [[44100, 19, 485100], [48000, 11, 528000]]) {
      const wav = makeWav({
        channels: 1, sampleRate, frames: edge + 2,
        sample: (i) => i === edge ? -32768 : 0,
      })
      await withFixture((path) => writeFile(path, wav), async (file) => {
        const header = Buffer.alloc(12)
        await file.read(header, 0, 4, null)
        const actual = await worker.run({ file, peaksPerSecond })
        await file.read(header, 4, 8, null)
        assert.deepEqual(header, wav.subarray(0, 12))
        assert.deepEqual(actual, await oracle(wav, peaksPerSecond))
      })
    }
  })

  test('silence includes peak 12 and exactly 0.4 seconds, excludes peak 13 and short runs', async () => {
    const sampleRate = 48000
    const peaksPerSecond = 10
    const levels = [85, 85, 85, 85, 86, 85, 85, 85, 86, 85, 85, 85, 85]
    const wav = makeWav({
      channels: 2, sampleRate, frames: levels.length * 4800,
      sample: (i, ch) => ch ? -levels[Math.floor(i / 4800)] : 0,
    })
    await withFixture((path) => writeFile(path, wav), async (file) => {
      const actual = await host().run({ file, peaksPerSecond })
      assert.deepEqual(actual, await oracle(wav, peaksPerSecond))
      assert.deepEqual([...actual.peaks], [12, 12, 12, 12, 13, 12, 12, 12, 13, 12, 12, 12, 12])
      assert.deepEqual(actual.silences, [{ start: 0, end: 0.4 }, { start: 0.9, end: 1.3 }])
    })
  })

  test('malformed WAV, request and peak-limit rejection release the slot', async () => {
    const worker = host(false)
    const mutate = (fn) => { const copy = Buffer.from(stereo); fn(copy); return copy }
    for (const wav of [
      stereo.subarray(0, -1), mutate((b) => b.write('RIFX')), mutate((b) => b.writeUInt16LE(3, 20)),
      mutate((b) => b.writeUInt16LE(3, 22)), mutate((b) => b.writeUInt16LE(2, 32)),
      mutate((b) => b.writeUInt32LE(0xffffffff, 50)), mutate((b) => b.write('fmt ', 36)),
      mutate((b) => b.write('JUNK', 46)), mutate((b) => b.write('ds64', 36)),
    ]) {
      await withFixture((path) => writeFile(path, wav), (file) => assert.rejects(
        worker.run({ file, peaksPerSecond: 73 }), code('invalid'),
      ))
    }
    await withFixture((path) => writeFile(path, longWav()), async (file) => {
      for (const options of [{ peaksPerSecond: 1000 }, { peaksPerSecond: 0 }, { range: [1, 0] }, { range: new Array(2) }]) {
        await assert.rejects(worker.run({ file, peaksPerSecond: 73, ...options }), code('invalid'))
      }
      assert((await worker.run({ file, peaksPerSecond: 73, range: [0, 0.5] })).peaks.length > 0)
    })
  })

  test('well-framed wrong peak count is rejected and never cached', async (t) => {
    const worker = host()
    const spawn = childProcess.spawn
    const os = process.platform === 'darwin' ? 'macos' : process.platform
    const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch]
    const response = Buffer.concat([
      Buffer.from(`orbital-stream/2 0.1.0 ${os} ${arch}\nBR`),
      Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 255]),
    ])
    await withFixture((path) => writeFile(path, stereo), async (file) => {
      const request = { file, peaksPerSecond: historyRate, range: historyRange }
      const mock = t.mock.method(childProcess, 'spawn', (_executable, _args, options) =>
        spawn(process.execPath, ['-e', `process.stdin.resume(); process.stdout.write(Buffer.from('${response.toString('hex')}', 'hex'))`], options))
      syncBuiltinESMExports()
      try {
        await assert.rejects(worker.run(request), code('protocol'))
      } finally {
        mock.mock.restore()
        syncBuiltinESMExports()
      }
      assert.deepEqual(await worker.run(request), await oracle(stereo, historyRate, historyRange))
    })
  })

  test('empty 44.1 kHz packet-edge range rejects a block marker before notifying the caller', async (t) => {
    const worker = host(false)
    const spawn = childProcess.spawn
    const os = process.platform === 'darwin' ? 'macos' : process.platform
    const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch]
    const response = Buffer.concat([
      Buffer.from(`orbital-stream/2 0.1.0 ${os} ${arch}\nBR`),
      Buffer.alloc(8),
    ])
    // The start rounds up to the fifth packet in frames, and the end excludes that packet.
    const range = [0.23219954648526075, 5 * 2048 / 44100]
    const expected = await oracle(stereo, historyRate, range)
    assert.equal(expected.peaks.length, 0)
    await withFixture((path) => writeFile(path, stereo), async (file) => {
      let reads = 0
      const request = { file, peaksPerSecond: historyRate, range, onFirstBlock: () => reads++ }
      const mock = t.mock.method(childProcess, 'spawn', (_executable, _args, options) =>
        spawn(process.execPath, ['-e', `process.stdin.resume(); process.stdout.write(Buffer.from('${response.toString('hex')}', 'hex'))`], options))
      syncBuiltinESMExports()
      try {
        await assert.rejects(worker.run(request), code('protocol'))
      } finally {
        mock.mock.restore()
        syncBuiltinESMExports()
      }
      assert.equal(reads, 0, 'invalid block marker fired onFirstBlock')
      assert.deepEqual(await worker.run(request), expected)
      assert.equal(reads, 0, 'valid empty response fired onFirstBlock')
    })
  })

  test('real child cancels after PCM begins, times out, rejects stale replies and recovers', async () => {
    const worker = host(false)
    await withFixture((path) => writeFile(path, longWav()), async (file, path) => {
      const request = { file, peaksPerSecond: 73 }
      let stopping
      let busy
      await assert.rejects(worker.run({ ...request, onFirstBlock() {
        stopping = Promise.all([worker.cancel(), worker.cancel()])
        busy = assert.rejects(worker.run(request), code('busy'))
      } }), code('cancelled'))
      assert(stopping)
      await stopping
      await busy
      await assert.rejects(worker.run({ ...request, timeoutMs: 1 }), code('timeout'))
      await assert.rejects(worker.run({ ...request, onFirstBlock() {
        worker.setProject('other', 1)
        worker.setProject('m3-stream', 1)
      } }), code('stale'))
      await assert.rejects(worker.run({ ...request, onFirstBlock() {
        worker.setProject('m3-stream', 2)
      } }), code('stale'))
      await assert.rejects(worker.run({ ...request, onFirstBlock() {
        const fd = openSync(path, 'r+')
        try {
          assert.equal(writeSync(fd, Buffer.from([0, 128]), 0, 2, 44), 2)
        } finally {
          closeSync(fd)
        }
      } }), code('stale'))
      assert((await worker.run(request)).peaks.length > 0)
    })
  })

  test('one-entry versioned cache invalidates on request, revision and same-size file edits', async () => {
    const worker = host()
    await withFixture((path) => writeFile(path, stereo), async (file, path) => {
      let reads = 0
      const request = { file, peaksPerSecond: 73, onFirstBlock: () => reads++ }
      const first = await worker.run(request)
      const expected = await oracle(stereo, 73)
      first.peaks.fill(255)
      first.silences.length = 0
      assert.deepEqual(await worker.run(request), expected)
      assert.equal(reads, 1)
      await worker.run({ ...request, range: historyRange })
      assert.equal(reads, 2)
      worker.setProject('m3-stream', 2)
      await worker.run({ ...request, range: historyRange })
      assert.equal(reads, 3)
      await worker.run(request)
      const { atime, mtime } = await file.stat()
      const changed = Buffer.from(stereo)
      changed.writeInt16LE(-32768, 54)
      await writeFile(path, changed)
      await utimes(path, atime, mtime)
      const actual = await worker.run(request)
      assert.equal(reads, 5)
      assert.deepEqual(actual, await oracle(changed, 73))
      assert.notDeepEqual(actual, expected)
    })
  })

  if (includeLong) test('15-minute synthetic stereo WAV matches production peaks and timestamps', async () => {
    await withFixture(writeLong, async (file, path) => {
      const { size } = await file.stat()
      assert.equal(size, 172800044)
      const actual = await host(false).run({ file, peaksPerSecond: 53 })
      assert.equal(actual.peaks.length, 47700)
      assert.equal(actual.silentSpans.length, 450)
      assert.deepEqual(actual, await oracle(await openAsBlob(path), 53))
    })
  })
}

async function measure(fn) {
  const start = performance.now()
  const value = await fn()
  return { value, ms: performance.now() - start }
}

async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function benchmark() {
  async function workload(create, peaksPerSecond, range, samples) {
    return withFixture(create, async (file, path) => {
      const worker = host(false)
      const native = async () => {
        const input = await open(path, 'r')
        try {
          return await worker.run({ file: input, peaksPerSecond, range })
        } finally {
          await input.close()
        }
      }
      const tsRun = async () => oracle(await openAsBlob(path), peaksPerSecond, range)
      async function pair(nativeFirst) {
        const first = await measure(nativeFirst ? native : tsRun)
        const second = await measure(nativeFirst ? tsRun : native)
        const [a, b] = nativeFirst ? [first, second] : [second, first]
        assert.deepEqual(a.value, b.value)
        const resultSha256 = createHash('sha256')
          .update(a.value.peaks).update(JSON.stringify(a.value.silences)).digest('hex')
        return { first: nativeFirst ? 'native' : 'typescript', nativeMs: a.ms, typescriptMs: b.ms, resultSha256 }
      }
      const cold = await pair(true)
      const warmups = []
      for (let i = 0; i < 3; i++) warmups.push(await pair(i % 2 !== 0))
      const raw = []
      for (let i = 0; i < samples; i++) raw.push(await pair(i % 2 === 0))
      function percentiles(key) {
        const sorted = raw.map((sample) => sample[key]).sort((a, b) => a - b)
        const middle = Math.floor(sorted.length / 2)
        const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
        return { median, p95: sorted[Math.ceil(sorted.length * 0.95) - 1], p99: sorted[Math.ceil(sorted.length * 0.99) - 1] }
      }
      return {
        bytes: (await file.stat()).size, fixtureSha256: await sha256(path), peaksPerSecond, range, cold, warmups, raw,
        nativeMs: percentiles('nativeMs'), typescriptMs: percentiles('typescriptMs'),
      }
    })
  }

  const short = await workload((path) => writeFile(path, stereo), historyRate, historyRange, 20)
  const long = await workload(writeLong, 53, undefined, 3)
  const paths = [
    'package-lock.json', 'rust/Cargo.lock', 'rust/Cargo.toml', 'rust/rust-toolchain.toml',
    'rust/crates/orbital-worker/src/bin/stream-wav.rs', 'rust/target/release/stream-wav',
    'scripts/rust/m3/stream-host.mjs', 'scripts/rust/m3/stream-test.mjs',
    'scripts/rust/m3/fixtures.mjs', 'scripts/rust/m3/oracle.mjs', runtimeSource,
  ]
  const hashes = await Promise.all(paths.map(async (path) => [path, await sha256(new URL(path, root))]))
  hashes.push(['mediabunny entry', await sha256(new URL(import.meta.resolve('mediabunny')))])
  console.log(JSON.stringify({
    platform: process.platform, arch: process.arch, os: release(), cpu: cpus()[0]?.model, memory: totalmem(),
    node: process.version, mediabunny, rangeVersion,
    rust: execFileSync('rustup', ['run', '1.99.0', 'rustc', '--version'], { encoding: 'utf8' }).trim(),
    timing: 'First call per workload after fixture creation, warm filesystem cache. Native includes spawn on every call, cache disabled.',
    sha256: Object.fromEntries(hashes), short, long,
  }, null, 2))
}

if (args[0] === '--bench') await benchmark()
else registerTests(args[0] === '--long')
