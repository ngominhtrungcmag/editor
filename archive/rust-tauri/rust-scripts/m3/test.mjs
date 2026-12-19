// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { homedir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createMediaHost, createMediaHostForTest } from './host.mjs'
import { longWav, makeWav, mono, stereo } from './fixtures.mjs'
import { analysisOracle, probeOracle } from './oracle.mjs'

const rust = new URL('../../../rust/', import.meta.url)
const executable = fileURLToPath(new URL(
  'target/release/orbital-worker' + (process.platform === 'win32' ? '.exe' : ''), rust,
))
const cargo = join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo')
execFileSync(cargo, ['build', '--release', '--locked', '-p', 'orbital-worker'], {
  cwd: rust, stdio: 'inherit',
})

const probe = { operation: 'probe', wav: mono }
const code = (code) => ({ code })
const analysis = (wav, end, peaksPerSecond, start = 0) => ({ operation: 'analysis', wav, start, end, peaksPerSecond })
const slice = (wav, start, end) => ({ operation: 'slice', wav, start, end })

function setup(t, host = createMediaHost()) {
  t.after(() => host.close())
  host.setProject('alpha', 7)
  return host
}

test('release worker probe matches the actual DAPI WAV metadata', async (t) => {
  const host = setup(t)
  for (const wav of [mono, stereo]) {
    const result = await host.run({ operation: 'probe', wav })
    const oracle = await probeOracle(wav)
    assert.equal(result.format, oracle.format)
    assert.equal(result.mimeType, oracle.mimeType)
    assert.equal(oracle.tracks.length, 1)
    const [track] = oracle.tracks
    assert.equal(track.type, 'audio')
    assert.equal(result.codec, track.codec)
    assert.equal(result.firstTimestamp, track.firstTimestamp)
    assert.equal(result.sampleRate, track.sampleRate)
    assert.equal(result.channels, track.channels)
    assert.equal(result.duration, track.duration)
    assert.equal(result.duration, oracle.duration)
  }
})

test('release stereo slice preserves exact interleaved samples and exclusive end', async (t) => {
  const host = setup(t)
  const start = 20013
  const end = 20019
  const result = await host.run(slice(stereo, start, end))
  assert.equal(result.channels, 2)
  assert.equal(result.pcm16le.length, (end - start) * 4)
  const expected = [
    [87, -1013], [88, -1014], [89, -1015],
    [90, -1016], [91, -1017], [92, -1018],
  ]
  const frames = expected.map((_, i) => [
    result.pcm16le.readInt16LE(i * 4), result.pcm16le.readInt16LE(i * 4 + 2),
  ])
  assert.deepEqual(frames, expected)
  assert(!frames.some(([left, right]) => left === 93 || right === -1019))
  const last = await host.run(slice(stereo, 50199, 50200))
  assert.deepEqual([...last.pcm16le], [0, 0, 0, 0])
  await assert.rejects(host.run(slice(stereo, 50199, 50201)), code('invalid'))
})

test('release peaks and silence match production TypeScript on mono, stereo and bounded long WAV', async (t) => {
  const host = setup(t)
  for (const [wav, end, rate] of [[mono, 12001, 29], [stereo, 50200, 73], [longWav(), 4_000_000, 97]]) {
    const { peaks, silentSpans } = await host.run(analysis(wav, end, rate))
    assert(silentSpans.length > 0)
    assert(peaks.some((peak) => peak > 12))
    assert.deepEqual({ peaks, silentSpans }, await analysisOracle(wav, rate))
  }
  const start = 19547
  const end = 48325
  // The native range is an exact frame-only crop. Production TypeScript ranges
  // are seconds-based on the original track and therefore have different
  // sample boundaries and peak grouping for this interval.
  const rangeFixture = makeWav({
    channels: 2, sampleRate: 44100, frames: end - start,
    sample: (frame, ch) => stereo.readInt16LE(54 + (2 * (start + frame) + ch) * 2),
  })
  const nativeRange = await host.run(analysis(stereo, end, 73, start))
  const frameOnlyOracle = await analysisOracle(rangeFixture, 73)
  assert.deepEqual(
    { peaks: nativeRange.peaks, silentSpans: nativeRange.silentSpans },
    frameOnlyOracle,
  )
  const productionRange = await analysisOracle(stereo, 73, [start / 44100, end / 44100])
  assert.equal(nativeRange.peaks.length, 48)
  assert.equal(productionRange.peaks.length, 51)
})

test('release rejects unsupported or malformed bytes and enforces input/output bounds', async (t) => {
  const host = setup(t)
  const bad = (mutate) => {
    const wav = Buffer.from(mono)
    mutate(wav)
    return wav
  }
  for (const wav of [
    mono.subarray(0, -1),
    bad((b) => b.write('RIFX')),
    bad((b) => b.writeUInt16LE(3, 20)),
    bad((b) => b.writeUInt16LE(3, 22)),
    bad((b) => b.writeUInt32LE(1, 28)),
    bad((b) => b.writeUInt32LE(0xffffffff, 40)),
    bad((b) => b.write('fmt ', 36)),
    bad((b) => b.write('JUNK', 36)),
    Buffer.alloc(16 * 1024 * 1024 + 1),
  ]) await assert.rejects(host.run({ operation: 'probe', wav }), code('invalid'))
  for (const job of [
    { operation: 'exec', wav: mono },
    { ...probe, path: 'some.wav' },
    { ...probe, wav: '/some.wav' },
    { ...probe, timeoutMs: 30001 },
    slice(mono, -1, 1),
    slice(mono, 1, 1),
    analysis(stereo, 100, 1001),
    analysis(longWav(), 4_000_000, 1000),
  ]) await assert.rejects(host.run(job), code('invalid'))
  assert.throws(() => host.setProject('alpha\n', 7), code('invalid'))
  assert.throws(() => host.setProject('alpha', -1), code('invalid'))
  assert.equal((await host.run(probe)).frames, 12001)
})

test('release validates raw framing, operation, deadline and project without the host', () => {
  const raw = (input) => spawnSync(executable, [], { input, env: {}, timeout: 5000 })
  for (const [length, bytes] of [[0, 4], [17, 4], [0xffffffff, 4], [19, 6]]) {
    const frame = Buffer.alloc(bytes)
    frame.writeUInt32LE(length)
    assert.equal(raw(frame).status, 1)
  }
  const request = Buffer.alloc(4 + 18 + 1 + mono.length)
  request.writeUInt32LE(request.length - 4)
  request[4] = 1
  request.writeUInt32LE(23, 5)
  request[21] = 1
  request[22] = 97
  mono.copy(request, 23)
  const response = (frame) => {
    const { status, stdout } = raw(frame)
    assert.equal(status, 0)
    const start = 4 + stdout.readUInt32LE()
    assert.equal(stdout.readUInt32LE(start), 6)
    assert.equal(stdout.length, start + 10)
    return [...stdout.subarray(start + 4)]
  }
  assert.deepEqual(response(request), [1, 23, 0, 0, 0, 2])
  request.writeBigUInt64LE(BigInt(Date.now() + 5000), 13)
  request[4] = 99
  assert.deepEqual(response(request), [1, 23, 0, 0, 0, 1])
  request[4] = 1
  request[22] = 47
  assert.deepEqual(response(request), [1, 23, 0, 0, 0, 1])
})

function fake(mode) {
  return spawn(process.execPath, [fileURLToPath(new URL('fake-worker.mjs', import.meta.url)), mode], {
    env: {}, stdio: ['pipe', 'pipe', 'ignore', 'ipc'],
  })
}

test('fake late replies are discarded after stale revision or same-revision project switch', async (t) => {
  let child
  const host = setup(t, createMediaHostForTest(() => (child = fake('hold'))))
  async function held(switchTo, expected) {
    const job = host.run(probe)
    const outcome = expected === 'stale' ? assert.rejects(job, code('stale')) : job
    const [message] = await once(child, 'message')
    assert.equal(message, 'received')
    await assert.rejects(host.run(probe), code('busy'))
    switchTo()
    child.send('release')
    return outcome
  }
  await held(() => host.setProject('beta', 7), 'stale')
  await held(() => host.setProject('beta', 8), 'stale')
  await held(() => {
    host.setProject('alpha', 8)
    host.setProject('beta', 8)
  }, 'stale')
  assert.equal((await held(() => host.setProject('beta', 8))).frames, 12001)
})

test('cancellation and deadline reap a child before freeing the slot', async (t) => {
  let child
  const host = setup(t, createMediaHostForTest(() => (child = fake('hold'))))
  const outcome = assert.rejects(host.run(probe), code('cancelled'))
  await once(child, 'message')
  const closed = host.cancel()
  assert.strictEqual(host.cancel(), closed)
  await assert.rejects(host.run(probe), code('busy'))
  await closed
  await outcome
  assert.equal(child.signalCode, 'SIGKILL')
  assert.equal(host.cancel(), undefined)

  const slow = setup(t, createMediaHostForTest(() => (child = fake('silent'))))
  await assert.rejects(slow.run({ ...probe, timeoutMs: 150 }), code('timeout'))
  assert.equal(child.signalCode, 'SIGKILL')
})

test('crash has no automatic retry and a distinct later job spawns a worker', async (t) => {
  let starts = 0
  const host = setup(t, createMediaHostForTest(() => fake(++starts === 1 ? 'crash' : 'ok')))
  await assert.rejects(host.run(probe), code('crash'))
  assert.equal(starts, 1)
  assert.equal((await host.run(probe)).sampleRate, 8000)
  assert.equal(starts, 2)
})

test('missing artifact and malformed identity or response fail closed', async (t) => {
  const missing = setup(t, createMediaHostForTest(() =>
    spawn(fileURLToPath(new URL('target/release/no-such-orbital-worker', rust)), [], {
      env: {}, stdio: ['pipe', 'pipe', 'ignore'],
    })))
  await assert.rejects(missing.run(probe), code('unavailable'))
  for (const mode of ['version', 'platform', 'wrong-id', 'invalid-shape', 'oversize']) {
    let child
    const host = setup(t, createMediaHostForTest(() => (child = fake(mode))))
    const expected = mode === 'version' || mode === 'platform' ? 'unavailable' : 'protocol'
    await assert.rejects(host.run(probe), code(expected))
    assert.equal(child.signalCode, 'SIGKILL')
  }
})
