// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { cpus, release, tmpdir, totalmem } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ALL_FORMATS, BlobSource, Input } from 'mediabunny'
import ts from 'typescript'
import { generate, run, tools } from './probe-corpus.mjs'
import { packetStats, packetTarget, probeNative } from './probe-native.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const sources = ['apps/web/src/dapi/handlers/probe.ts', 'package-lock.json', 'rust/Cargo.lock',
  'scripts/rust/m3/probe-test.mjs', 'scripts/rust/m3/probe-corpus.mjs', 'scripts/rust/m3/probe-native.mjs']
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fileHash = (file) => hash(readFileSync(file))
const mimeTypes = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.mp4': 'video/mp4', '.webm': 'video/webm' }
const splitAv1Formats = {
  'av1-bt709-640x360.webm': 'yuv420p',
  'av1-bt709-640x360-10bit.webm': 'yuv420p10le',
}

function generateCodecVariants(dir, files, unavailable) {
  const av1 = ['-c:v', 'libsvtav1', '-preset', '12', '-svtav1-params', 'lp=1']
  const bt709 = ['-colorspace', 'bt709', '-color_trc', 'bt709', '-color_primaries', 'bt709']
  const recipes = [
    ['av1-bt709.webm', 'av1.webm', [...av1, ...bt709]],
    ['av1-10bit.webm', 'av1.webm', [...av1, '-pix_fmt', 'yuv420p10le']],
    ['avc3.mp4', 'h264.mp4', ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-tag:v', 'avc3']],
    ...Object.entries(splitAv1Formats).map(([name, pixelFormat]) =>
      [name, 'av1.webm', [...av1, ...bt709, '-pix_fmt', pixelFormat], '640x360']),
  ]
  for (const [name, original, options, dimensions = '160x96'] of recipes) {
    if (!files.includes(original)) {
      unavailable.push({ name, reason: unavailable.find((fixture) => fixture.name === original).reason })
      continue
    }
    const result = run(tools.ffmpeg, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-max_alloc', '67108864',
      '-filter_threads', '1', '-f', 'lavfi', '-i', `testsrc2=size=${dimensions}:rate=24:duration=1`,
      ...options, '-threads', '1', join(dir, name),
    ], 30_000)
    assert.equal(result.status, 0, `Unable to generate ${name}: ${result.error?.code ?? result.stderr.trim()}`)
    files.push(name)
  }
}

function checkPacketPrefix() {
  const packets = Array.from({ length: packetTarget }, (_, pts) => ({ pts, duration: 1, size: 2 }))
  assert.deepEqual(packetStats(packets.slice(1), false), {})
  assert.deepEqual(packetStats(packets, false), {})
  const expected = { packetCount: packetTarget, averagePacketRate: 1, averageBitrate: 16 }
  assert.deepEqual(packetStats(packets, true), expected)
  packets.push({ pts: packetTarget - 1, duration: 2, size: 2 })
  assert.deepEqual(packetStats(packets, false), {})
  packets.push({ pts: packetTarget + 1, duration: 1, size: 2 })
  assert.deepEqual(packetStats(packets, false), { ...expected, packetCount: packetTarget + 1 })
}

function checkFailedProbe(dir) {
  const executable = join(dir, 'failed-ffprobe')
  writeFileSync(executable, `#!/bin/sh
printf '%s\\n' '{"format":{"format_name":"wav"},"streams":[]}'
exit 1
`, { mode: 0o700 })
  const original = tools.ffprobe
  tools.ffprobe = executable
  try {
    assert.deepEqual(probeNative(join(dir, 'unused.wav')),
      { value: { format: null, tracks: [] }, raw: null, peakChildRssBytes: null })
  } finally {
    tools.ffprobe = original
  }
}

function checkAv1PacketData(dir) {
  const firstRow = `\n00000000: 0a0f 0200 000d 2627 fb38 95f2 2040 4020  ......&'.8.. @@ `
  const secondRow = '\n00000010: 8032 e557 1000 8620 8082 0410 2fbc 0800  ................'
  const invalidPackets = {
    'missing.webm': { size: '35' },
    'truncated.webm': { size: '35', data: '\n00000000: 0a20 0000 0000 0000 0000 0000 0000 0000' },
    'missing-row.webm': { size: '32', data: firstRow },
    'discontinuous.webm': { size: '32', data: firstRow + secondRow.replace('00000010', '00000020') },
    'malformed-row.webm': { size: '32', data: firstRow + secondRow.replace('8032', '80z2') },
    'short-row.webm': { size: '32', data: firstRow + secondRow.replace(' 0800', '     ') },
    'missing-ascii.webm': { size: '32', data: firstRow + secondRow.slice(0, -16) },
    'partial-ascii.webm': { size: '32', data: firstRow + secondRow.slice(0, -1) },
    'extra-ascii.webm': { size: '32', data: firstRow + secondRow + '.' },
    'nonprintable-ascii.webm': { size: '32', data: firstRow + secondRow.slice(0, -1) + '\t' },
    'short-packet.webm': { size: '16', data: firstRow + secondRow },
  }
  const packets = { ...invalidPackets,
    'short-final-row.webm': { size: '17', data: `${firstRow}\n00000010: ${'80'.padEnd(39)}  .\n` },
  }
  const executable = join(dir, 'av1-ffprobe.mjs')
  writeFileSync(executable, `#!${process.execPath}
import { basename } from 'node:path'
const args = process.argv.slice(2)
const packets = ${JSON.stringify(packets)}
console.log(JSON.stringify(args.includes('-show_streams') ? {
  format: { format_name: 'matroska,webm' },
  streams: [{ index: 0, codec_type: 'video', codec_name: 'av1', pix_fmt: 'yuv420p10le', color_range: 'tv',
    extradata: '\\n00000000: 8100 4000 0000 0000 0000 0000 0000 0000' }],
} : { packets: [packets[basename(args.at(-1))]] }))
`, { mode: 0o700 })
  const original = tools.ffprobe
  tools.ffprobe = executable
  try {
    for (const name of Object.keys(invalidPackets)) {
      assert.deepEqual(probeNative(join(dir, name)),
        { value: { format: null, tracks: [] }, raw: null, peakChildRssBytes: null }, name)
    }
    assert.equal(probeNative(join(dir, 'short-final-row.webm')).dapiCompatibilityMimeType,
      'video/webm; codecs="av01.0.31M.08"')
  } finally {
    tools.ffprobe = original
  }
}

function checkTimedChildLifetime(dir, name, code, output) {
  const original = tools.ffprobe
  const pidFile = join(dir, `${name}.pid`)
  const executable = join(dir, `timed-ffprobe-${name}.mjs`)
  writeFileSync(executable, `#!${process.execPath}
import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
process.stdout.on('error', () => {})
process.stdout.write(${output})
setTimeout(() => {}, 12_000)
`, { mode: 0o700 })
  const readPid = () => Number(readFileSync(pidFile, 'utf8'))
  let reaped = false
  try {
    tools.ffprobe = executable
    assert.throws(() => probeNative(join(dir, 'unused.wav')), { code })
    const pid = readPid()
    assert(Number.isInteger(pid) && pid > 0)
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, `${name} child still alive: ${pid}`)
    reaped = true
  } finally {
    tools.ffprobe = original
    if (!reaped && existsSync(pidFile)) {
      const pid = readPid()
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch (error) {
          if (error.code !== 'ESRCH') throw error
        }
      }
    }
  }
}

function productionProbe() {
  const source = ts.createSourceFile(sources[0], readFileSync(join(root, sources[0]), 'utf8'), ts.ScriptTarget.Latest, true)
  const snippets = ['PROBE_SAMPLE_PACKETS', 'probe'].map((name) => {
    const declaration = source.statements.find((statement) =>
      statement.declarationList?.declarations.some((node) => node.name.getText() === name))
    assert(declaration, `Missing DAPI declaration ${name}`)
    return declaration.getText().replace(/^export /, '')
  })
  const { outputText } = ts.transpileModule(snippets.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  const bindings = { ALL_FORMATS, BlobSource, Input, resolveAsset: (_ctx, asset) => asset,
    getAssetFile: (asset) => asset.blob, assetName: (asset) => asset.name }
  const oracle = new Function(...Object.keys(bindings), `${outputText}\nreturn { probe, PROBE_SAMPLE_PACKETS }`)(...Object.values(bindings))
  assert.equal(oracle.PROBE_SAMPLE_PACKETS, packetTarget)
  return oracle.probe
}

function differences(native, oracle, field = '') {
  if (Object.is(native, oracle)) return []
  if (native && oracle && typeof native === 'object' && typeof oracle === 'object') {
    return [...new Set([...Object.keys(native), ...Object.keys(oracle)])].flatMap((key) =>
      differences(native[key], oracle[key], field ? `${field}.${key}` : key))
  }
  return [{ field, native: native ?? null, oracle: oracle ?? null,
    status: native === undefined || oracle === undefined ? 'missing' : 'different' }]
}

function summary(samples, field) {
  const sorted = samples.map((sample) => sample[field]).sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return {
    median: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
    p95: sorted[Math.ceil(0.95 * sorted.length) - 1],
    p99: sorted[Math.ceil(0.99 * sorted.length) - 1],
  }
}

async function measure(operation) {
  const start = performance.now()
  const result = await operation()
  return { result, ms: performance.now() - start }
}

async function exercise(dir, name, oracle, benchmark) {
  const file = join(dir, name)
  const size = statSync(file).size
  assert(size > 0 && size <= 16 * 1024 * 1024, 'Unexpected generated fixture size')
  const bytes = readFileSync(file)
  const mimeType = mimeTypes[extname(name)] ?? 'application/octet-stream'
  const base = { id: name, name, path: name, type: mimeType.startsWith('audio/') ? 'AUDIO' : 'VIDEO', mimeType, size }
  const native = () => {
    const result = probeNative(file)
    return { ...result, value: { ...base, ...result.value } }
  }
  const production = () => oracle({ path: { ...base, blob: new Blob([bytes]) } }, {})
  const firstNative = await measure(native)
  const firstTs = await measure(production)
  const compared = differences(firstNative.result.value, firstTs.result)
  const rejected = name === 'malformed.bin' || name === 'truncated.wav'
  if (!rejected && !splitAv1Formats[name]) {
    assert(firstNative.result.raw?.streams.length > 0, `Generated fixture has no streams: ${name}`)
  }
  if (rejected) {
    assert.equal(firstNative.result.value.format, null)
    assert.equal(firstTs.result.format, null)
  }
  const video = firstNative.result.raw?.streams.find((stream) => stream.codec_type === 'video')
  if (name === 'av1-bt709.webm') assert.equal(video?.color_space, 'bt709')
  if (name === 'av1-10bit.webm') assert.equal(video?.pix_fmt, 'yuv420p10le')
  if (splitAv1Formats[name]) assert.equal(firstTs.result.mimeType, 'video/webm; codecs="av01.0.31M.08"', name)
  if (name === 'avc3.mp4') assert.equal(video?.codec_tag_string, 'avc3')
  if (name === 'vfr.mp4') assert(video?.avg_frame_rate && video.avg_frame_rate !== video.r_frame_rate)
  if (name === 'rotated.mp4') assert(firstNative.result.value.tracks[0].rotation % 180 === 90)
  if (!benchmark && name === 'hevc.mp4') {
    assert.equal(video?.codec_tag_string, 'hvc1')
    const { nativeMimeType, dapiCompatibilityMimeType } = firstNative.result
    assert.match(nativeMimeType, /^video\/mp4; codecs="hvc1\./)
    assert.equal(dapiCompatibilityMimeType, firstTs.result.mimeType)
    assert.equal(nativeMimeType, dapiCompatibilityMimeType.replace('codecs="hev1.', 'codecs="hvc1.'))
  }
  if (!benchmark && name === 'av1.webm') {
    const { nativeMimeType, dapiCompatibilityMimeType } = firstNative.result
    assert.match(nativeMimeType, /^video\/webm; codecs="av01\.\d\.\d{2}[MH]\.\d{2}"$/)
    if (video?.mime_codec_string) assert.equal(nativeMimeType, `video/webm; codecs="${video.mime_codec_string}"`)
    assert.ok(dapiCompatibilityMimeType, 'Generated AV1 needs packet-derived compatibility evidence')
  }
  const evidence = {
    name, bytes: size, sha256: hash(bytes),
    native: firstNative.result.value, oracle: firstTs.result, ffprobe: firstNative.result.raw, differences: compared,
    nativeMimeType: firstNative.result.nativeMimeType, dapiCompatibilityMimeType: firstNative.result.dapiCompatibilityMimeType,
    exact: compared.length === 0,
    status: rejected ? 'malformed' : firstTs.result.format === null ? 'oracle-rejected' : compared.length ? 'mismatch' : 'exact',
    cold: { nativeMs: firstNative.ms, tsMs: firstTs.ms },
  }
  if (!benchmark || rejected) return evidence

  const pairs = []
  const sampleCount = name === 'long.wav' ? 3 : 20
  for (let i = 0; i < 3 + sampleCount; i++) {
    const nativeFirst = i % 2 === 0
    const first = await measure(nativeFirst ? native : production)
    const second = await measure(nativeFirst ? production : native)
    const [a, b] = nativeFirst ? [first, second] : [second, first]
    assert.deepEqual(a.result.value, firstNative.result.value)
    assert.deepEqual(b.result, firstTs.result)
    pairs.push({ first: nativeFirst ? 'native' : 'ts', nativeMs: a.ms, tsMs: b.ms })
  }
  const raw = pairs.slice(3)
  return { ...evidence, warmups: pairs.slice(0, 3), raw,
    latencyMs: { native: summary(raw, 'nativeMs'), ts: summary(raw, 'tsMs') },
    nativePeakChildRssBytes: firstNative.result.peakChildRssBytes,
    nativeMemoryGate: 'HOLD',
    nodeProcessMemoryAfterPairs: process.memoryUsage(),
    nodeProcessMaxRssKiB: process.resourceUsage().maxRSS,
  }
}

function inventory(executable) {
  const file = realpathSync(executable)
  const version = run(file, ['-version'])
  const license = run(file, ['-L'])
  assert.equal(version.status, 0)
  assert.equal(license.status, 0)
  const dynamic = process.platform === 'darwin' ? run('/usr/bin/otool', ['-L', file]) : null
  return { path: file, bytes: statSync(file).size, sha256: fileHash(file), version: version.stdout.trim(),
    license: license.stdout.trim(), directLinkedLibraries: dynamic?.status === 0 ? dynamic.stdout.trim().split('\n').slice(1) : null }
}

const options = process.argv.slice(2)
assert(options.length === 0 || (options.length === 1 && options[0] === '--bench'), 'Usage: node scripts/rust/m3/probe-test.mjs [--bench]')
const benchmark = options.length === 1
if (!benchmark) checkPacketPrefix()
const binaries = Object.fromEntries(Object.entries(tools).map(([name, executable]) => [name, inventory(executable)]))
const decoders = run(tools.ffprobe, ['-v', 'error', '-decoders'])
assert.equal(decoders.status, 0)
const relevantDecoders = decoders.stdout.split('\n').flatMap((line) => {
  const match = line.match(/^\s*[AV]\S*\s+(pcm_s16le|pcm_s24le|mp3|aac|flac|h264|hevc|vp9|av1)\s/)
  return match ? [match[1]] : []
})
const gst = (process.platform === 'darwin' ? '/opt/homebrew/bin/' : '/usr/bin/') + 'gst-discoverer-1.0'
const gstreamer = existsSync(gst) ? run(gst, ['--version']) : null
const loadStart = performance.now()
const oracle = productionProbe()
const oracleSetupMs = performance.now() - loadStart
const dir = mkdtempSync(join(tmpdir(), 'editor-m3-probe-corpus-'))
try {
  if (!benchmark) {
    checkFailedProbe(dir)
    checkTimedChildLifetime(dir, 'deadline', 'ETIMEDOUT', JSON.stringify('{"format":{"format_name":"wav"},"streams":[]}'))
    checkTimedChildLifetime(dir, 'overflow', 'ENOBUFS', "'x'.repeat(2 * 1024 * 1024)")
  }
  const { files, unavailable } = generate(dir, benchmark)
  assert(files.includes('pcm16.wav') && files.includes('pcm24.wav'), 'Required PCM fixtures failed to generate')
  assert(!benchmark || files.includes('long.wav'), 'Required long fixture failed to generate')
  if (!benchmark) generateCodecVariants(dir, files, unavailable)
  const corpus = []
  for (const name of files) corpus.push(await exercise(dir, name, oracle, benchmark))
  if (!benchmark) {
    assert.deepEqual(corpus.filter(({ status }) => status !== 'malformed').flatMap(({ name, differences }) =>
      differences.map((difference) => ({ name, ...difference }))), [], 'Native metadata parity regressed')
    for (const { name, nativeMimeType, dapiCompatibilityMimeType, oracle, ffprobe } of corpus) {
      const splitFormat = splitAv1Formats[name]
      if (splitFormat) {
        const video = ffprobe.streams.find((stream) => stream.codec_type === 'video')
        assert.equal(video?.pix_fmt, splitFormat)
        assert.equal(video?.color_space, 'bt709')
      }
      if (splitFormat || name === 'av1-bt709.webm' || name === 'av1-10bit.webm') {
        assert.match(nativeMimeType, splitFormat === 'yuv420p10le' || name === 'av1-10bit.webm' ? /\.10"$/ : /\.08"$/)
        assert.equal(dapiCompatibilityMimeType, oracle.mimeType)
      }
      if (name === 'avc3.mp4') assert.equal(nativeMimeType, oracle.mimeType)
    }
    checkAv1PacketData(dir)
  }
  console.log(JSON.stringify({
    baseline: 'c04e3806d82163461129bb76059016d69296dbc0', mode: benchmark ? 'benchmark' : 'smoke',
    platform: { os: process.platform, release: release(), arch: process.arch, cpu: cpus()[0]?.model, memoryBytes: totalmem() },
    node: process.version,
    mediabunny: JSON.parse(readFileSync(join(root, 'node_modules/mediabunny/package.json'), 'utf8')).version,
    sourceSha256: Object.fromEntries(sources.map((file) => [file, fileHash(join(root, file))])),
    methodology: {
      input: 'Generated path for ffprobe; same bytes supplied as a new Blob to the unmodified DAPI handler body with local asset bindings.',
      latency: 'FFprobe process startup and JSON parsing included. Fixture generation, hashing and comparisons excluded.',
      cold: 'First use per fixture after dependency import, inventory and fixture generation. Shared Node process and filesystem cache. First corpus entry is the first probe call on each arm.',
      memory: 'FFprobe runs directly so the deadline and output cap terminate the child. The runner does not report child RSS, so native memory remains HOLD. Node metrics include the whole harness and both arms.',
      parity: 'Exact JS values. FFprobe demuxer packetization, timestamps, track IDs and tags can differ. SAR, color, pixel format and frame rates are native observations outside the DAPI probe schema.',
    },
    binaries, relevantDecoders, oracleSetupMs, unavailableEncoders: unavailable, corpus,
    backendEvaluation: {
      ffmpeg: 'Generated corpus exercises demuxing and metadata only. Installed executable size and direct linked libraries are local evidence. A release would need platform-specific dependencies, licensing and packaging review.',
      gstreamer: { present: gstreamer !== null, version: gstreamer?.status === 0 ? gstreamer.stdout.trim() : null,
        assessment: 'Coverage, license obligations, installed footprint and memory depend on the chosen core and plugin set. No GStreamer measurements in this harness.' },
      rust: 'Existing MPL-2.0 worker handles bounded mono/stereo PCM16LE WAV. Broader support needs a pinned demuxer/codec inventory and license, binary-size and memory measurements. No new Rust codec crate or build.',
      promotion: 'HOLD',
    },
  }, null, 2))
} finally {
  rmSync(dir, { recursive: true })
}
