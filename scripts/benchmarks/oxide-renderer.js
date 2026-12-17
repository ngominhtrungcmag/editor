// SPDX-License-Identifier: MPL-2.0
import { mount } from '@diffusionstudio/reconciler'
import {
  createRuntimeWorld, disposeDecoders, FramePromises, FrameRate, Mode, RenderSurface, Root,
  Scene, transformSystem, waveformAsset, Workarea,
} from '@diffusionstudio/runtime'
import { createEncoder } from '@diffusionstudio/encoder'
import { BlobSource, CanvasSink, canEncodeVideo, EncodedPacketSink, Input, MP4 } from 'mediabunny'

function check(condition, message) {
  if (!condition) throw new Error(message)
}

globalThis.oxideEncode = async (code, resolution) => {
  check(crossOriginIsolated && typeof SharedArrayBuffer === 'function', 'Encoder requires cross-origin isolation')
  const fps = 30
  const frames = 15
  const width = resolution * 16 / 9
  const bitrate = 10e6
  if (resolution === 2160 && !await canEncodeVideo('avc', { width, height: resolution, bitrate })) {
    return { skip: 'AVC unavailable at 3840×2160' }
  }
  const root = await navigator.storage.getDirectory()
  const name = resolution + '.mp4'
  const target = await root.getFileHandle(name, { create: true })
  const world = createRuntimeWorld('oxide-trial')
  const canvas = document.createElement('canvas')
  world.set(Mode, { value: 'offline-video' })
  world.set(RenderSurface, { canvas, ctx: canvas.getContext('2d'), resolution: 1 })
  world.set(FramePromises, { list: [] })
  world.set(FrameRate, { value: fps })
  let mounted
  try {
    const start = performance.now()
    mounted = mount(code, world)
    transformSystem(world)
    const [scene] = world.query(Scene)
    scene.add(Workarea({ start: 0, end: frames }))
    const mountedAt = performance.now()
    const encoder = await createEncoder(world, {
      format: 'mp4', target, audio: { enabled: false }, video: { codec: 'avc', resolution, bitrate },
    })
    const readyAt = performance.now()
    const result = await encoder.render()
    const closedAt = performance.now()
    if (result.type === 'error') throw result.error
    check(result.type === 'success' && result.data === undefined, 'Expected finalized file target')

    return { backend: 'Canvas/Mediabunny', codec: 'avc', width, height: resolution, fps, frames,
      mountAndTransformMs: mountedAt - start, encoderSetupMs: readyAt - mountedAt, renderThroughCloseMs: closedAt - readyAt }
  } finally {
    mounted?.dispose()
    disposeDecoders(world, world.get(Root))
    world.destroy()
  }
}

globalThis.oxideValidate = async ({ width, height, fps, frames }) => {
  const start = performance.now()
  const root = await navigator.storage.getDirectory()
  const name = height + '.mp4'
  const file = await (await root.getFileHandle(name)).getFile()
  const input = new Input({ formats: [MP4], source: new BlobSource(file) })
  try {
    const track = await input.getPrimaryVideoTrack()
    check(track && await track.getCodec() === 'avc'
      && await track.getDisplayWidth() === width && await track.getDisplayHeight() === height, 'Unexpected video metadata')
    check((await input.getAudioTracks()).length === 0, 'Unexpected audio track')
    const timestamps = []
    for await (const packet of new EncodedPacketSink(track).packets()) timestamps.push(packet.timestamp)
    timestamps.sort((a, b) => a - b)
    check(timestamps.length === frames && timestamps.every((timestamp, i) => Math.abs(timestamp - i / fps) < 0.0001), 'Invalid frame timestamps')
    check(Math.abs(await input.computeDuration() - frames / fps) < 0.0001, 'Unexpected duration')
    const sink = new CanvasSink(track, { width: 160 })
    for (const timestamp of [0, timestamps.at(-1)]) {
      const frame = await sink.getCanvas(timestamp)
      check(frame && Math.abs(frame.timestamp - timestamp) < 0.0001, 'Frame could not be decoded')
      const { canvas } = frame
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
      check(data.some((value, index) => index % 4 !== 3 && value > 32), 'Decoded frame is blank')
    }
    return { bytes: file.size, validationMs: performance.now() - start }
  } finally {
    input.dispose()
    await root.removeEntry(name)
  }
}

globalThis.oxideWaveform = async () => {
  const response = await fetch('/short.wav')
  check(response.ok, 'Missing short PCM fixture')
  const wav = await response.blob()
  const asset = { type: 'AUDIO', duration: 12001 / 8000, handle: { getFile: async () => wav } }
  const start = performance.now()
  const { dataUrl, silences } = await waveformAsset(asset, { start: 0, end: 1, scale: 1 })
  check(dataUrl.startsWith('data:image/png;base64,') && dataUrl.length > 1000, 'Invalid TS waveform image')
  return { backend: 'typescript', pngDataUrlLength: dataUrl.length, silences, ms: performance.now() - start }
}

globalThis.oxideCompareLongWaveform = async (duration, sampleRate) => {
  const response = await fetch('/long.wav')
  check(response.ok, 'Missing long PCM fixture')
  const wav = await response.blob()
  const asset = { type: 'AUDIO', duration, handle: { getFile: async () => wav } }
  const render = async (end, options) => {
    const start = performance.now()
    const { dataUrl, silences } = await waveformAsset(asset, { start: 0, end, scale: 1, ...options })
    const ms = performance.now() - start
    const prefix = 'data:image/png;base64,'
    check(dataUrl.startsWith(prefix) && dataUrl.length > 1000, 'Invalid long waveform image')
    const png = Uint8Array.fromBase64(dataUrl.slice(prefix.length))
    const digest = await crypto.subtle.digest('SHA-256', png)
    const pngSha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    return { pngSha256, silences, ms }
  }
  const typescript = await render(duration)
  let wasm
  if (OXIDE_WAVEFORM_WASM) {
    const api = await import('../../packages/rust-bridge/generated/loader.js')
    await api.default()
    check(api.abi_version() === 1, 'Unexpected waveform Wasm ABI')
    const usePeakBytes = typeof api.reduce_peak_bytes === 'function'
    const reducePeaks = usePeakBytes ? api.reduce_peak_bytes : api.reduce_peaks
    check(typeof reducePeaks === 'function' && typeof api.scan_silence === 'function', 'Missing waveform Wasm kernels')
    const renderWasm = async (end) => {
      let reducedBlocks = 0
      let reducedFrames = 0
      let peaksPerSecond
      let scanCalls = 0
      let scannedPairs
      const result = await render(end, {
        reducePeaks(samples, channels, frameCursor, framesPerPeak) {
          const peaks = reducePeaks(samples, channels, frameCursor, framesPerPeak)
          const frames = samples.length / channels
          const bins = Math.floor((frameCursor + (frames - 1)) / framesPerPeak) - Math.floor(frameCursor / framesPerPeak) + 1
          if (usePeakBytes) {
            check(peaks instanceof Uint8Array && peaks.length === bins, 'Invalid Wasm peak byte block')
          } else {
            check(peaks instanceof Float64Array && peaks.length === bins && peaks.every((value) => value >= 0),
              'Invalid Wasm peak block')
          }
          reducedBlocks++
          reducedFrames += frames
          peaksPerSecond = Math.round(sampleRate / framesPerPeak)
          return peaks
        },
        scanSilence(...args) {
          const pairs = api.scan_silence(...args)
          check(pairs instanceof Uint32Array, 'Invalid Wasm silence scan result')
          scanCalls++
          scannedPairs = pairs
          return pairs
        },
      })
      const scannedSpans = (scannedPairs?.length ?? 0) / 2
      check(scannedSpans === result.silences.length && result.silences.every(({ start, end }, index) =>
        start === scannedPairs[2 * index] / peaksPerSecond && end === scannedPairs[2 * index + 1] / peaksPerSecond),
      'Rendered silence intervals differ from raw Wasm pairs')
      return { ...result, reducedBlocks, reducedFrames, scanCalls, scannedSpans }
    }
    wasm = []
    for (const [waveform, end] of [['short', 2], ['long', duration]]) {
      const pairs = []
      for (let i = -1; i < 6; i++) {
        const first = i % 2 === 0 ? 'typescript' : 'wasm'
        const pair = { first }
        for (const backend of first === 'typescript' ? ['typescript', 'wasm'] : ['wasm', 'typescript']) {
          pair[backend] = await (backend === 'typescript' ? render(end) : renderWasm(end))
        }
        pairs.push(pair)
      }
      wasm.push({ waveform, end, pairs })
    }
  }
  let peaksIpcMs
  globalThis.oxideLongPeaks = async ({ peaksPerSecond, range }) => {
    check(range[0] === 0 && range[1] === duration, 'Unexpected long waveform range')
    const start = performance.now()
    const response = await fetch('/long-peaks', {
      method: 'POST', headers: { 'x-peaks-per-second': String(peaksPerSecond) },
    })
    check(response.ok, `Rust waveform sampler failed (${response.status})`)
    const peaks = new Uint8ClampedArray(await response.arrayBuffer())
    peaksIpcMs = performance.now() - start
    check(peaks.length > 0, 'Missing Rust waveform peaks')
    return peaks
  }
  try {
    return { typescript, rust: await render(duration), peaksIpcMs, wasm }
  } finally {
    delete globalThis.oxideLongPeaks
  }
}
