// SPDX-License-Identifier: MPL-2.0
import { spawn } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const executableUrl = new URL(
  '../../../rust/target/release/orbital-worker' + (process.platform === 'win32' ? '.exe' : ''),
  import.meta.url,
)

export const workerBinary = new URL(executableUrl)

export function fixedWorkerAvailable() {
  try {
    for (const name of ['../../../rust/', '../../../rust/target/', '../../../rust/target/release/']) {
      // The trailing slash would cause lstat to follow a directory symlink.
      if (!lstatSync(new URL(name.slice(0, -1), import.meta.url)).isDirectory()) return false
    }
    return lstatSync(executableUrl).isFile()
  } catch {
    return false
  }
}

const workerPlatform = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform]
const workerArch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch]
const identity = Buffer.from(`orbital-worker/0.1.0\0${workerPlatform}\0${workerArch}`)
const maxWav = 16 * 1024 * 1024
const maxFrames = 65_536
const maxResponse = 20 + maxFrames * 5
const operations = new Map([
  ['probe', { opcode: 1, fields: [] }],
  ['slice', { opcode: 2, fields: ['start', 'end'] }],
  ['analysis', { opcode: 3, fields: ['start', 'end', 'peaksPerSecond'] }],
])
const commonFields = ['operation', 'wav', 'timeoutMs']

class WorkerError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

function uint(value, max = 0xffffffff) {
  return Number.isInteger(value) && value >= 0 && value <= max
}

function requestHeader(selection, job) {
  const { operation, wav, start, end, peaksPerSecond, timeoutMs = 5000 } = job
  const spec = operations.get(operation)
  const opcode = spec?.opcode
  if (!spec || Object.keys(job).some((key) => !commonFields.includes(key) && !spec.fields.includes(key)) || !Buffer.isBuffer(wav) || wav.length < 44 || wav.length > maxWav ||
      !uint(timeoutMs, 30_000) || timeoutMs === 0 ||
      (opcode > 1 && (!uint(start) || !uint(end) || end <= start || end > (wav.length - 44) / 2)) ||
      (opcode === 2 && end - start > maxFrames) ||
      (opcode === 3 && (!uint(peaksPerSecond, 1000) || peaksPerSecond === 0))) {
    throw new WorkerError('invalid')
  }

  const project = Buffer.from(selection.projectId, 'ascii')
  const options = [0, 0, 8, 12][opcode]
  const header = Buffer.alloc(4 + 18 + project.length + options)
  header.writeUInt32LE(header.length - 4 + wav.length)
  header[4] = opcode
  header.writeUInt32LE(selection.revision, 9)
  header[21] = project.length
  project.copy(header, 22)
  if (opcode > 1) {
    const offset = 22 + project.length
    header.writeUInt32LE(start, offset)
    header.writeUInt32LE(end, offset + 4)
    if (opcode === 3) header.writeUInt32LE(peaksPerSecond, offset + 8)
  }
  return { header, wav, timeoutMs, opcode, start, end, peaksPerSecond }
}

function decode(frame, job) {
  if (frame.length < 6 || frame[0] !== 1 || frame.readUInt32LE(1) !== job.id) {
    throw new WorkerError('protocol')
  }
  const status = frame[5]
  if (frame.length === 6 && (status === 1 || status === 2)) {
    throw new WorkerError(status === 1 ? 'invalid' : 'timeout')
  }
  if (status !== 0 || frame.length < 16) throw new WorkerError('protocol')

  const sampleRate = frame.readUInt32LE(6)
  const channels = frame.readUInt16LE(10)
  const frames = frame.readUInt32LE(12)
  const payload = frame.subarray(16)
  if (sampleRate < 8000 || sampleRate > 192_000 || (channels !== 1 && channels !== 2) ||
      frames === 0 || frames * channels * 2 > job.wav.length - 44 ||
      (job.opcode > 1 && job.end > frames)) {
    throw new WorkerError('protocol')
  }
  const metadata = { sampleRate, channels, frames, duration: frames / sampleRate }
  if (job.opcode === 1 && payload.length === 0) {
    return { ...metadata, format: 'WAVE', mimeType: 'audio/wav', codec: 'pcm-s16', firstTimestamp: 0 }
  }
  if (job.opcode === 2 && payload.length === (job.end - job.start) * channels * 2) {
    return { ...metadata, pcm16le: payload }
  }
  if (job.opcode === 3 && payload.length >= 4) {
    const count = payload.readUInt32LE()
    const expected = Math.floor((job.end - job.start - 1) / (sampleRate / job.peaksPerSecond)) + 1
    if (count !== expected || count > maxFrames || payload.length < 4 + count) {
      throw new WorkerError('protocol')
    }
    const peaks = payload.subarray(4, 4 + count)
    const silentSpans = []
    const minimum = Math.round(job.peaksPerSecond * 0.4)
    let offset = 4 + count
    let start = -1
    for (let i = 0; i <= count; i++) {
      if (i < count && peaks[i] <= 12) {
        if (start === -1) start = i
      } else if (start !== -1) {
        if (i - start >= minimum) {
          if (offset + 8 > payload.length || payload.readUInt32LE(offset) !== start ||
              payload.readUInt32LE(offset + 4) !== i) throw new WorkerError('protocol')
          silentSpans.push({ start, end: i })
          offset += 8
        }
        start = -1
      }
    }
    if (offset === payload.length) return { ...metadata, peaks, silentSpans }
  }
  throw new WorkerError('protocol')
}

function readFrames(onFrame, onFailure) {
  const prefix = Buffer.alloc(4)
  let buffer = prefix
  let used = 0
  return (chunk) => {
    try {
      while (chunk.length) {
        const count = Math.min(chunk.length, buffer.length - used)
        chunk.copy(buffer, used, 0, count)
        used += count
        chunk = chunk.subarray(count)
        if (used !== buffer.length) continue
        used = 0
        if (buffer === prefix) {
          const length = prefix.readUInt32LE()
          if (length < 3 || length > maxResponse) throw new WorkerError('protocol')
          buffer = Buffer.allocUnsafe(length)
        } else {
          if (chunk.length) throw new WorkerError('protocol')
          const frame = buffer
          buffer = prefix
          onFrame(frame)
        }
      }
    } catch {
      onFailure()
    }
  }
}

function makeHost(startWorker) {
  let selection
  let child
  let closed
  let ready = false
  let retiring = false
  let pending
  let nextId = 0

  function finish(error, value) {
    const job = pending
    if (!job) return
    pending = undefined
    clearTimeout(job.timer)
    if (error) job.reject(error)
    else job.resolve(value)
  }

  function retire(code) {
    if (!child || retiring) return closed
    retiring = true
    const worker = child
    const reaped = closed
    worker.kill('SIGKILL')
    // Keep the slot occupied until close confirms reaping and stdio closure.
    void reaped.then(() => finish(new WorkerError(code)))
    return reaped
  }

  function send() {
    if (!pending || retiring) return
    pending.sent = true
    child.stdin.cork()
    try {
      child.stdin.write(pending.header)
      child.stdin.write(pending.wav)
    } finally {
      child.stdin.uncork()
    }
  }

  function start() {
    const worker = startWorker()
    child = worker
    ready = false
    retiring = false
    closed = new Promise((resolve) => {
      worker.once('close', () => {
        child = undefined
        if (!retiring) finish(new WorkerError(ready ? 'crash' : 'unavailable'))
        resolve()
      })
    })
    worker.on('error', () => retire('unavailable'))
    worker.stdin.on('error', () => retire(ready ? 'crash' : 'unavailable'))
    worker.stdout.on('error', () => retire('crash'))
    worker.stdout.on('data', readFrames((frame) => {
      if (retiring) return
      if (!ready) {
        if (frame[0] !== 0) throw new WorkerError('protocol')
        if (frame[1] !== 1 || frame[2] !== 0b111 || !frame.subarray(3).equals(identity)) {
          retire('unavailable')
          return
        }
        ready = true
        send()
        return
      }
      if (!pending?.sent) throw new WorkerError('protocol')
      if (performance.now() >= pending.expires) {
        retire('timeout')
        return
      }
      try {
        const result = decode(frame, pending)
        if (performance.now() >= pending.expires) retire('timeout')
        else if (selection !== pending.selection) finish(new WorkerError('stale'))
        else finish(undefined, result)
      } catch (error) {
        if (error.code === 'invalid') finish(error)
        else retire(error.code === 'timeout' ? 'timeout' : 'protocol')
      }
    }, () => retire('protocol')))
  }

  return {
    setProject(projectId, revision) {
      if (typeof projectId !== 'string' || projectId.length < 1 || projectId.length > 64 ||
          /[^A-Za-z0-9_-]/.test(projectId) ||
          !uint(revision)) throw new WorkerError('invalid')
      if (selection?.projectId !== projectId || selection.revision !== revision) {
        selection = { projectId, revision }
      }
    },
    async run(job) {
      if (pending || (child && retiring)) throw new WorkerError('busy')
      if (!workerPlatform || !workerArch) throw new WorkerError('unavailable')
      if (!selection || !job || typeof job !== 'object') throw new WorkerError('invalid')
      const request = requestHeader(selection, job)
      const wav = Buffer.from(request.wav)
      const id = nextId = (nextId % 0xffffffff) + 1
      request.header.writeUInt32LE(id, 5)
      request.header.writeBigUInt64LE(BigInt(Date.now() + request.timeoutMs), 13)
      return new Promise((resolve, reject) => {
        pending = {
          ...request, wav, id, selection, resolve, reject,
          expires: performance.now() + request.timeoutMs,
          timer: setTimeout(() => retire('timeout'), request.timeoutMs),
        }
        try {
          if (!child) start()
          else if (ready) send()
        } catch {
          if (child) retire('unavailable')
          else finish(new WorkerError('unavailable'))
        }
      })
    },
    cancel() {
      return pending ? retire('cancelled') : undefined
    },
    close() {
      return retire('cancelled')
    },
  }
}

export function createMediaHost() {
  const executable = fileURLToPath(executableUrl)
  return makeHost(() => {
    if (!fixedWorkerAvailable()) throw new WorkerError('unavailable')
    return spawn(executable, [], {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {},
    })
  })
}

// Test seam for process lifecycle and protocol faults.
export const createMediaHostForTest = makeHost
