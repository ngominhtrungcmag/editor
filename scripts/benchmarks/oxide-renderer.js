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

globalThis.oxideCompareLongWaveform = async (duration) => {
  const response = await fetch('/long.wav')
  check(response.ok, 'Missing long PCM fixture')
  const wav = await response.blob()
  const asset = { type: 'AUDIO', duration, handle: { getFile: async () => wav } }
  const render = async () => {
    const start = performance.now()
    const { dataUrl, silences } = await waveformAsset(asset, { start: 0, end: duration, scale: 1 })
    const ms = performance.now() - start
    const prefix = 'data:image/png;base64,'
    check(dataUrl.startsWith(prefix) && dataUrl.length > 1000, 'Invalid long waveform image')
    const png = Uint8Array.fromBase64(dataUrl.slice(prefix.length))
    const digest = await crypto.subtle.digest('SHA-256', png)
    const pngSha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    return { pngSha256, silences, ms }
  }
  const typescript = await render()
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
    return { typescript, rust: await render(), peaksIpcMs }
  } finally {
    delete globalThis.oxideLongPeaks
  }
}
