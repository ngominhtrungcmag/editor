// SPDX-License-Identifier: MPL-2.0
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const executable = fileURLToPath(new URL('../../../rust/target/release/stream-wav', import.meta.url))
const os = process.platform === 'darwin' ? 'macos' : process.platform
const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch]
const workerVersion = `orbital-stream/2 0.1.0 ${os} ${arch}\n`
const identity = Buffer.from(workerVersion)
const maxPeaks = 65_536
const maxResponse = identity.length + 1 + 9 + maxPeaks * 5
export const rangeVersion = 'mediabunny-1.50.6-wav-pcm-v1'

const failure = (code) => Object.assign(new Error(code), { code })

function selectFrames(frames, sampleRate, range) {
  if (!range) return [0, frames]
  // The PCM decoder advances the timestamp by duration after its first seek.
  const packet = 2048
  const [start, end] = range
  const first = Math.floor(Math.min(start * sampleRate / packet, (frames - 1) / packet)) * packet
  let selectedStart = first
  let cursor = first
  let timestamp = first / sampleRate
  while (cursor < frames && timestamp < end) {
    // A later packet at the requested start supersedes its seek predecessor.
    if (timestamp <= start) selectedStart = cursor
    const length = Math.min(packet, frames - cursor)
    cursor += length
    timestamp += length / sampleRate
  }
  return [selectedStart, cursor]
}

// Read bounded RIFF metadata from the caller's descriptor, independently of the worker.
async function expectedPeakCount(file, size, peaksPerSecond, range, checkCurrent) {
  const header = Buffer.alloc(16)
  async function read(position, length) {
    for (let offset = 0; offset < length;) {
      const { bytesRead } = await file.read(header, offset, length - offset, position + offset)
      checkCurrent()
      if (bytesRead === 0) throw failure('invalid')
      offset += bytesRead
    }
  }

  await read(0, 12)
  if (header.toString('latin1', 0, 4) !== 'RIFF' || header.toString('latin1', 8, 12) !== 'WAVE'
    || header.readUInt32LE(4) + 8 !== size) throw failure('invalid')

  let cursor = 12
  let sampleRate
  let stride
  let dataSize
  for (let chunks = 0; cursor < size && chunks < 4096; chunks++) {
    if (size - cursor < 8) throw failure('invalid')
    await read(cursor, 8)
    const tag = header.toString('latin1', 0, 4)
    const length = header.readUInt32LE(4)
    const offset = cursor + 8
    cursor = offset + length + length % 2
    if (cursor > size) throw failure('invalid')
    if (tag === 'fmt ') {
      if (sampleRate !== undefined || length !== 16) throw failure('invalid')
      await read(offset, 16)
      const channels = header.readUInt16LE(2)
      sampleRate = header.readUInt32LE(4)
      stride = header.readUInt16LE(12)
      if (header.readUInt16LE(0) !== 1 || header.readUInt16LE(14) !== 16
        || (channels !== 1 && channels !== 2) || sampleRate < 8000 || sampleRate > 192000
        || stride !== channels * 2 || header.readUInt32LE(8) !== sampleRate * stride) throw failure('invalid')
    } else if (tag === 'data') {
      if (dataSize !== undefined) throw failure('invalid')
      dataSize = length
    } else if (tag === 'ds64' || tag === 'LIST' || tag === 'ID3 ' || tag === 'id3 ') {
      throw failure('invalid')
    }
  }
  if (cursor !== size || sampleRate === undefined || !dataSize || dataSize % stride !== 0) throw failure('invalid')
  const [start, end] = selectFrames(dataSize / stride, sampleRate, range)
  const count = start === end ? 0 : Math.floor((end - start - 1) / (sampleRate / peaksPerSecond)) + 1
  if (count > maxPeaks) throw failure('invalid')
  return count
}

function decodeResult(bytes, peaksPerSecond, startTime, count, spanCount) {
  const peaks = Buffer.from(bytes.subarray(0, count))
  const silentSpans = []
  let previousEnd = -1
  for (let i = 0; i < spanCount; i++) {
    const offset = count + i * 8
    const start = bytes.readUInt32LE(offset)
    const end = bytes.readUInt32LE(offset + 4)
    if (start <= previousEnd || end > count || end - start < Math.max(1, Math.round(0.4 * peaksPerSecond))) {
      throw failure('protocol')
    }
    silentSpans.push({ start, end })
    previousEnd = end
  }
  const silences = silentSpans.map(({ start, end }) => ({
    start: startTime + start / peaksPerSecond,
    end: startTime + end / peaksPerSecond,
  }))
  return { peaks, silentSpans, silences }
}

function runWorker(job, fd, peaksPerSecond, range, expectedCount, onFirstBlock) {
  const child = spawn(executable, [], { env: {}, stdio: ['pipe', 'pipe', 'ignore', fd] })
  job.child = child
  return new Promise((resolve, reject) => {
    const stdout = Buffer.allocUnsafe(maxResponse)
    let size = 0
    let result
    let protocolError
    let sawBlock = false
    let offset = 0
    const tag = () => stdout.toString('ascii', offset, Math.min(size, offset + 1))

    child.on('error', () => { protocolError ??= failure('unavailable') })
    child.stdin.on('error', () => {}) // A closing child is reported by the close event.
    child.stdout.on('data', (chunk) => {
      if (job.error || protocolError) return
      try {
        if (result || size + chunk.length > stdout.length) throw failure('protocol')
        chunk.copy(stdout, size)
        size += chunk.length
        if (size < identity.length) return
        if (offset === 0) {
          if (!stdout.subarray(0, identity.length).equals(identity)) throw failure('unavailable')
          offset = identity.length
        }
        if (tag() === 'I' && size === offset + 1) return
        if (size === offset) return
        if (tag() === 'B' && !sawBlock) {
          if (expectedCount === 0) throw failure('protocol')
          sawBlock = true
          offset++
          onFirstBlock?.()
          if (job.error || size === offset) return
        }
        if (tag() === 'I' && size === offset + 1) return
        if (tag() !== 'R') throw failure('protocol')
        if (size < offset + 9) return
        const count = stdout.readUInt32LE(offset + 1)
        const spanCount = stdout.readUInt32LE(offset + 5)
        const end = offset + 9 + count + spanCount * 8
        if (count !== expectedCount || sawBlock !== (count > 0) || spanCount > Math.ceil(count / 2) || size > end) throw failure('protocol')
        if (size === end) {
          result = decodeResult(stdout.subarray(offset + 9, end), peaksPerSecond, range?.[0] ?? 0, count, spanCount)
        }
      } catch (error) {
        protocolError = error
        child.kill('SIGKILL')
      }
    })
    const request = Buffer.alloc(20)
    request.writeUInt32LE(peaksPerSecond)
    request.writeDoubleLE(range?.[0] ?? 0, 4)
    request.writeDoubleLE(range?.[1] ?? 0, 12)
    child.stdin.end(request)
    child.on('close', (code) => {
      if (job.error || protocolError) return reject(job.error ?? protocolError)
      if (code !== 0) return reject(failure('crash'))
      if (size === offset + 1 && tag() === 'I' && offset >= identity.length) return reject(failure('invalid'))
      if (!result) return reject(failure('protocol'))
      resolve(result)
    })
  })
}

async function fingerprint(file) {
  const stat = await file.stat({ bigint: true })
  if (!stat.isFile() || stat.size < 12n || stat.size > 0x100000007n) throw failure('invalid')
  return { size: Number(stat.size), key: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':') }
}

function copyResult(result) {
  return {
    peaks: Buffer.from(result.peaks),
    silentSpans: result.silentSpans.map((span) => ({ ...span })),
    silences: result.silences.map((span) => ({ ...span })),
  }
}

// The trusted caller owns authorization and the read-only FileHandle until run settles.
// onFirstBlock is a synchronous observer and fires only when the worker reads PCM.
export function createStreamHost({ cache = true } = {}) {
  let project
  let revision
  let generation = 0
  let active
  let cached

  function stop(code) {
    if (active && !active.error) {
      active.error = failure(code)
      active.child?.kill('SIGKILL')
    }
    return active?.done
  }

  return {
    setProject(id, version) {
      if (typeof id !== 'string' || !/^[\w.-]{1,64}$/.test(id) || !Number.isSafeInteger(version) || version < 0) {
        throw failure('invalid')
      }
      if (id === project && version === revision) return
      project = id
      revision = version
      generation++
      cached = undefined
    },
    async run({ file, peaksPerSecond, range, timeoutMs = 30_000, onFirstBlock }) {
      if (active) throw failure('busy')
      if (!arch || !['darwin', 'linux'].includes(process.platform)) throw failure('unavailable')
      if (!project || !Number.isInteger(file?.fd) || file.fd < 0 || typeof file.stat !== 'function' || typeof file.read !== 'function'
        || !Number.isInteger(peaksPerSecond) || peaksPerSecond < 1 || peaksPerSecond > 1000
        || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000
        || (onFirstBlock !== undefined && typeof onFirstBlock !== 'function')
        || (range !== undefined && (!Array.isArray(range) || range.length !== 2
          || !Number.isFinite(range[0]) || !Number.isFinite(range[1]) || range[0] < 0 || range[1] <= range[0]))) {
        throw failure('invalid')
      }
      const window = range && [range[0], range[1]]
      const version = generation
      const job = {}
      active = job
      const deadline = performance.now() + timeoutMs
      const timer = setTimeout(() => stop('timeout'), timeoutMs)
      const checkCurrent = () => {
        if (job.error) throw job.error
        if (performance.now() >= deadline) throw failure('timeout')
        if (generation !== version) throw failure('stale')
      }
      job.done = (async () => {
        try {
          const before = await fingerprint(file)
          checkCurrent()
          const key = cache
            ? JSON.stringify([rangeVersion, workerVersion, project, revision, before.key, peaksPerSecond, window])
            : undefined
          if (cache && cached?.key === key) return copyResult(cached.result)

          const expectedCount = await expectedPeakCount(file, before.size, peaksPerSecond, window, checkCurrent)
          const result = await runWorker(job, file.fd, peaksPerSecond, window, expectedCount, onFirstBlock)
          checkCurrent()
          const after = await fingerprint(file)
          checkCurrent()
          if (before.key !== after.key) throw failure('stale')
          if (!cache) return result
          cached = { key, result }
          return copyResult(result)
        } finally {
          clearTimeout(timer)
          active = undefined
        }
      })()
      return job.done
    },
    async cancel() {
      await stop('cancelled')?.catch(() => {})
    },
  }
}
