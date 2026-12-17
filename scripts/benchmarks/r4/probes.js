// SPDX-License-Identifier: MPL-2.0
import { AudioSample, AudioSampleSink, BlobSource, CanvasSink, EncodedPacketSink, Input, VideoSample } from 'mediabunny'
import { AudioDecoder as RuntimeAudioDecoder, KeyframeIndex, VideoBuffer } from '@diffusionstudio/runtime'
import { coveredMs } from './measure.mjs'

let active
let nextScope = 0
let pendingTasks = 0
let idleWaiter
const counters = Object.create(null)
const increment = (name, amount = 1) => { counters[name] = (counters[name] ?? 0) + amount }
const begin = () => performance.now()

function record(name, start, scope = active) {
  if (!scope || scope.closed) return
  const end = begin()
  const sample = scope.stages[name] ??= { n: 0, totalMs: 0, maxMs: 0 }
  sample.n++
  sample.totalMs += end - start
  sample.maxMs = Math.max(sample.maxMs, end - start)
  // shortcut: bound the coverage intervals, raise only if a measured handler exhausts the budget.
  if (scope.spans.length < 100_000) scope.spans.push([start, end])
  else scope.coverageTruncated = true
}

function time(name, operation) {
  if (!active) return operation()
  const scope = active
  const start = begin()
  try {
    const value = operation()
    if (value instanceof Promise) return value.finally(() => record(name, start, scope))
    record(name, start, scope)
    return value
  } catch (error) {
    record(name, start, scope)
    throw error
  }
}

globalThis.r4Probe = { sync: time, record }
export const resourceCounts = () => ({ ...counters })
export function resourceDelta(before) {
  return Object.fromEntries(Object.entries(counters).map(([key, count]) => [key, count - (before[key] ?? 0)]))
}

export async function collect(operation) {
  if (active) throw new Error('Overlapping probe scopes')
  const scope = { id: ++nextScope, stages: {}, spans: [], closed: false, coverageTruncated: false }
  const start = begin()
  active = scope
  try {
    const value = await operation()
    const end = begin()
    const covered = scope.coverageTruncated ? null : coveredMs(start, end, scope.spans)
    return { value, start: performance.timeOrigin + start, ms: end - start,
      probes: { stages: scope.stages, coveredMs: covered, unattributedMs: covered === null ? null : end - start - covered,
        coverageTruncated: scope.coverageTruncated } }
  } finally {
    scope.closed = true
    scope.spans.length = 0
    active = undefined
  }
}

function hook(target, method, wrap) {
  const original = target?.[method]
  if (typeof original !== 'function') return false
  target[method] = function (...args) { return wrap.call(this, original, args) }
  return true
}

export async function waitForMediaTasks() {
  while (pendingTasks) await new Promise((resolve) => { idleWaiter = resolve })
}

function track(target, method, label) {
  if (!hook(target, method, function (call, args) {
    const result = time(label, () => call.apply(this, args))
    if (!(result instanceof Promise)) return result
    pendingTasks++
    const done = () => {
      pendingTasks--
      if (!pendingTasks && idleWaiter) {
        const resolve = idleWaiter
        idleWaiter = undefined
        resolve()
      }
    }
    void result.then(done, done)
    return result
  })) missing.push(label)
}

const missing = []
export const probeGaps = () => [...missing]
function timed(target, method, label) {
  if (!hook(target, method, function (call, args) { return time(label, () => call.apply(this, args)) })) missing.push(label)
}
function counted(target, method, label) {
  if (!hook(target, method, function (call, args) {
    const value = call.apply(this, args)
    increment(label)
    return value
  })) missing.push(label)
}
function iterator(target, method, label) {
  if (!hook(target, method, function (call, args) {
    const result = call.apply(this, args)
    timed(result, 'next', label)
    track(result, 'return', 'cleanup.iteratorReturn')
    return result
  })) missing.push(label)
}

for (const [target, method, label] of [
  [BlobSource.prototype, '_read', 'read.blobSource'],
  [Blob.prototype, 'arrayBuffer', 'read.blobArrayBuffer'],
  [Input.prototype, 'getPrimaryVideoTrack', 'demux.openVideoTrack'],
  [Input.prototype, 'getPrimaryAudioTrack', 'demux.openAudioTrack'],
  [Input.prototype, 'dispose', 'cleanup.inputDispose'],
  [AudioSample.prototype, 'copyTo', 'audio.copyTo'],
  [OffscreenCanvas.prototype, 'convertToBlob', 'png.convertToBlob'],
  [VideoBuffer.prototype, 'seekTo', 'runtime.videoSeek'],
]) timed(target, method, label)
for (const [target, method, label] of [
  [VideoBuffer.prototype, 'initialize', 'runtime.videoInitialize'],
  [VideoBuffer.prototype, 'decodeKeyframe', 'runtime.decodeKeyframe'],
  [VideoBuffer.prototype, 'fillCache', 'runtime.fillVideoCache'],
  [RuntimeAudioDecoder.prototype, 'playTo', 'runtime.audioSchedule'],
  [KeyframeIndex.prototype, 'build', 'demux.keyframeIndex'],
]) track(target, method, label)
for (const [target, method, label] of [
  [CanvasSink.prototype, 'canvasesAtTimestamps', 'extraction.canvasIteratorNext'],
  [CanvasSink.prototype, 'canvases', 'extraction.sequentialCanvasNext'],
  [AudioSampleSink.prototype, 'samples', 'extraction.audioIteratorNext'],
  [EncodedPacketSink.prototype, 'packets', 'demux.packetIteratorNext'],
]) iterator(target, method, label)
for (const [target, method, label] of [
  [Input.prototype, 'dispose', 'input.dispose'],
  [VideoSample.prototype, 'close', 'videoSample.close'], [AudioSample.prototype, 'close', 'audioSample.close'],
  [globalThis.VideoFrame?.prototype, 'close', 'videoFrame.close'], [globalThis.AudioData?.prototype, 'close', 'audioData.close'],
  [ImageBitmap.prototype, 'close', 'imageBitmap.close'], [Worker.prototype, 'terminate', 'worker.terminate'],
  [URL, 'createObjectURL', 'url.create'], [URL, 'revokeObjectURL', 'url.revoke'],
  [EventTarget.prototype, 'addEventListener', 'listener.addCalls'],
  [EventTarget.prototype, 'removeEventListener', 'listener.removeCalls'],
]) counted(target, method, label)

for (const method of ['drawImage', 'fillRect', 'fillText', 'strokeText', 'stroke']) {
  timed(OffscreenCanvasRenderingContext2D.prototype, method, `canvas.${method}`)
}

hook(globalThis, 'createImageBitmap', function (call, args) {
  return call.apply(this, args).then((bitmap) => { increment('imageBitmap.create'); return bitmap })
})
hook(Document.prototype, 'createElement', function (call, args) {
  const element = call.apply(this, args)
  if (element instanceof HTMLCanvasElement) increment('canvas.domCreate')
  return element
})

for (const name of ['OffscreenCanvas', 'Worker', 'VideoDecoder', 'AudioDecoder']) {
  const Original = globalThis[name]
  if (!Original) { missing.push(name); continue }
  const decoder = name.endsWith('Decoder')
  const submissions = new WeakMap()
  if (decoder) {
    hook(Original.prototype, 'decode', function (call, [chunk]) {
      const queue = submissions.get(this)
      if (queue && active) {
        if (queue.size >= 256) { queue.delete(queue.keys().next().value); increment(`${name}.probeQueueEvicted`) }
        queue.set(chunk.timestamp, { start: begin(), scope: active.id })
      }
      increment(`${name}.decode`)
      increment(`${name}.queueDepthSum`, this.decodeQueueSize)
      return time(`decode.${name}.submit`, () => call.call(this, chunk))
    })
    for (const method of ['close', 'reset']) {
      hook(Original.prototype, method, function (call, args) {
        const result = call.apply(this, args)
        submissions.get(this)?.clear()
        increment(`${name}.${method}`)
        return result
      })
    }
  }
  globalThis[name] = new Proxy(Original, {
    construct(target, args, newTarget) {
      const queue = decoder ? new Map() : null
      if (decoder) {
        const { output, ...init } = args[0]
        args[0] = { ...init, output(frame) {
          increment(`${name}.output`)
          const submitted = queue.get(frame.timestamp)
          queue.delete(frame.timestamp)
          if (submitted && submitted.scope === active?.id) record(`decode.${name}.submitToOutput`, submitted.start)
          else if (active) increment(`${name}.unmatchedOutput`)
          return time(`decode.${name}.outputCallback`, () => output(frame))
        } }
      }
      const value = Reflect.construct(target, args, newTarget)
      increment(`${name}.create`)
      if (decoder) submissions.set(value, queue)
      return value
    },
  })
}
