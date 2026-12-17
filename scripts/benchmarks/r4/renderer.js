// SPDX-License-Identifier: MPL-2.0
import { AssetLibrary } from '@diffusionstudio/assets'
import { mount } from '@diffusionstudio/reconciler'
import {
  AudioEngine, Computed, FramePromises, FrameRate, HitRegions, Library, RenderSurface, Scene, Size, SourceError, Time,
  assetSystem, clearAudioTrackCache, clearKeyframeIndexCache, clearVideoTrackCache, createRuntimeWorld, focusEntities, getActiveEntity, motionSystem, playbackSystem, renderSystem, setActive,
  setPlayhead, stopPlayback, store, togglePlayback, transformSystem,
} from '@diffusionstudio/runtime'
import { filmstrip } from 'r4:filmstrip'
import { waveform } from 'r4:waveform'
import { collect, probeGaps, resourceCounts, resourceDelta, waitForMediaTasks } from './probes.js'

const handlers = { filmstrip, waveform }
const clock = () => performance.timeOrigin + performance.now()
const raf = () => new Promise((resolve) => requestAnimationFrame(resolve))
const check = (condition, message) => { if (!condition) throw new Error(message) }
let config
let catalog
const offlineViolations = { media: 0, font: 0, connect: 0, worker: 0, other: 0 }
document.addEventListener('securitypolicyviolation', ({ effectiveDirective }) => {
  const kind = effectiveDirective.split('-')[0]
  offlineViolations[Object.hasOwn(offlineViolations, kind) ? kind : 'other']++
})

globalThis.r4Configure = (input) => {
  check(!config, 'Renderer already configured')
  config = input
  catalog = new Map(input.files.map((file) => [file.path, file]))
}
globalThis.r4Memory = () => ({ usedJSHeapBytes: performance.memory?.usedJSHeapSize ?? null,
  totalJSHeapBytes: performance.memory?.totalJSHeapSize ?? null, heapLimitBytes: performance.memory?.jsHeapSizeLimit ?? null,
  externalBytes: null, arrayBufferBytes: null, counters: resourceCounts() })

function setupLibrary() {
  // Scope the transferred Files to the fresh library; the launch catalog holds metadata only.
  const loaded = new Map()
  const lookup = (path) => catalog.get(path.replace(/^\.\//, ''))
  const list = (parent) => {
    const prefix = parent ? parent + '/' : ''
    const entries = new Map()
    for (const [path, { size, mtime }] of catalog) {
      if (!path.startsWith(prefix) || path === parent) continue
      const [name, nested] = path.slice(prefix.length).split('/')
      entries.set(name, nested === undefined ? { name, kind: 'file', size, mtime } : { name, kind: 'directory', size: 0, mtime: 0 })
    }
    return [...entries.values()]
  }
  const read = (path) => {
    const entry = lookup(path)
    check(entry, 'Media source is outside the staged catalog')
    if (!loaded.has(entry.id)) {
      loaded.set(entry.id, globalThis.r4Probe.sync('read.stagedFile', async () => {
        const response = await fetch('/asset/' + entry.id)
        check(response.ok, 'Staged file could not be read')
        const blob = await response.blob()
        check(blob.size === entry.size, 'Staged file size changed')
        return new File([blob], path.split('/').at(-1), { type: entry.type, lastModified: entry.mtime })
      }))
    }
    return loaded.get(entry.id)
  }
  return new AssetLibrary({
    list: async (path) => list(path),
    stat: async (path) => lookup(path) ?? (list(path).length ? { size: 0, mtime: 0 } : null),
    file: read, readManifest: async () => null,
    writeManifest: async () => {},
    write: async () => { throw new Error('Staged project FS is read-only') },
    remove: async () => {},
  })
}

async function drain(world) {
  const pending = world.get(FramePromises).list
  let failure
  while (pending.length) {
    for (const result of await Promise.allSettled(pending.splice(0))) {
      if (result.status === 'rejected') failure ??= result.reason
    }
  }
  if (failure) throw failure
}

async function preview(tool, asset, world) {
  const before = resourceCounts()
  const { value: { png, ...metadata }, start, ms, probes } = await collect(() => handlers[tool](
    { path: config.media, start: 0, end: asset.duration, scale: 1 }, { session: () => ({ world }) },
  ))
  check(png instanceof Uint8Array && png.byteLength >= 24, 'Missing preview PNG')
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  check(view.getBigUint64(0) === 0x89504e470d0a1a0an && view.getUint32(12) === 0x49484452, 'Invalid PNG signature or IHDR')
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  check(width > 0 && height > 0 && probes.stages['png.dataUrlToBytes']?.n === 1, 'Missing PNG output or conversion probe')
  const sha256 = new Uint8Array(await crypto.subtle.digest('SHA-256', png)).toHex()
  const ipcStart = clock()
  const received = await r4Host.preview(tool, png)
  const ipcRoundTripMs = clock() - ipcStart
  check(sha256 === received.sha256 && png.byteLength === received.bytes, 'Renderer and main PNG bytes differ')
  return { start, handlerMs: ms, probes, ipcStart, ipcRoundTripMs, ipcMainHashMs: received.hashMs,
    counters: resourceDelta(before), parity: { sha256, bytes: png.byteLength, width, height, ...metadata } }
}

function videoEvent(video, name, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const controller = new AbortController()
    const finish = (error) => { controller.abort(); error ? reject(error) : resolve() }
    signal.addEventListener('abort', () => finish(new Error('Native video timed out')), { signal: controller.signal })
    video.addEventListener(name, () => finish(), { signal: controller.signal })
    video.addEventListener('error', () => finish(new Error('Native video failed')), { signal: controller.signal })
  })
}

async function nativePlayback(file, duration) {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.style.cssText = 'position:fixed;top:0;left:0;width:320px;height:180px'
  document.body.append(video)
  const url = URL.createObjectURL(file)
  let frameId
  const signal = AbortSignal.timeout(30_000)
  function frames(until) {
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new Error('Native frame callback timed out'))
      signal.addEventListener('abort', onAbort, { once: true })
      const values = []
      function onFrame(now, metadata) {
        values.push({ now, mediaTime: metadata.mediaTime, presentedFrames: metadata.presentedFrames,
          processingDuration: metadata.processingDuration ?? null })
        if (until(values)) {
          signal.removeEventListener('abort', onAbort)
          resolve(values)
        } else frameId = video.requestVideoFrameCallback(onFrame)
      }
      frameId = video.requestVideoFrameCallback(onFrame)
    })
  }
  try {
    check(typeof video.requestVideoFrameCallback === 'function' && typeof video.getVideoPlaybackQuality === 'function',
      'Native presentation metrics unavailable')
    const loaded = videoEvent(video, 'loadeddata', signal)
    video.src = url
    await loaded
    check(video.videoHeight === config.height, 'Unexpected native playback resolution')
    const start = clock()
    const before = video.getVideoPlaybackQuality()
    await video.play()
    const values = await frames((samples) => samples.at(-1).mediaTime - samples[0].mediaTime >= 2)
    video.pause()
    const after = video.getVideoPlaybackQuality()
    const continuousMs = clock() - start
    const seeks = []
    for (const portion of [0.25, 0.75, 0.5]) {
      const target = duration * portion
      const seekStart = clock()
      const seeked = videoEvent(video, 'seeked', signal)
      const presented = frames((samples) => Math.abs(samples.at(-1).mediaTime - target) <= 0.1)
      video.currentTime = target
      const [, samples] = await Promise.all([seeked, presented])
      seeks.push({ targetSeconds: target, presentedSeconds: samples.at(-1).mediaTime, start: seekStart, ms: clock() - seekStart })
    }
    return { start, continuousMs, width: video.videoWidth, height: video.videoHeight, seeks,
      frames: values.length, nativeTotalFrames: after.totalVideoFrames - before.totalVideoFrames,
      droppedFrames: after.droppedVideoFrames - before.droppedVideoFrames,
      missedCallbacks: values.at(-1).presentedFrames - values[0].presentedFrames + 1 - values.length,
      callbackIntervalsMs: values.slice(1).map(({ now }, i) => now - values[i].now),
      mediaIntervalsMs: values.slice(1).map(({ mediaTime }, i) => (mediaTime - values[i].mediaTime) * 1000),
      decoderProcessingMs: values.map(({ processingDuration }) => processingDuration === null ? null : processingDuration * 1000) }
  } finally {
    if (frameId !== undefined) video.cancelVideoFrameCallback(frameId)
    video.pause()
    video.removeAttribute('src')
    video.load()
    video.remove()
    URL.revokeObjectURL(url)
  }
}

async function runtimePlayback(world, scenes, measure) {
  const ready = async () => {
    assetSystem(world)
    await drain(world)
    playbackSystem(world)
    await drain(world)
    motionSystem(world)
    transformSystem(world)
    world.get(HitRegions).list.length = 0
    globalThis.r4Probe.sync('canvas.renderSystem', () => renderSystem(world))
  }
  const computed = store(world, Computed)
  const scene = scenes[0]
  const duration = (entity) => computed.duration[entity.id()] || 0
  const frameRate = world.get(FrameRate).value
  const seek = async (entity, frame) => {
    world.set(Time, { now: performance.now(), delta: 0 })
    setPlayhead(world, entity, frame)
    await ready()
    check(computed.localTime[entity.id()] === frame, 'Runtime playhead differs after seek')
  }
  for (const target of [...scenes, ...scenes.slice(0, 2)]) {
    await measure('runtime.switchThroughRender', async () => {
      const prior = getActiveEntity(world)
      if (prior) stopPlayback(world, prior)
      setActive(world, target)
      check(getActiveEntity(world) === target, 'Active scene did not change')
      focusEntities(world, [target])
      await seek(target, 0)
    })
  }
  setActive(world, scene)
  focusEntities(world, [scene])
  const total = duration(scene)
  check(total > 0, 'Mounted scene has no timeline')
  for (const portion of [0.25, 0.75, 0.5]) {
    await measure('runtime.seekThroughRender', () => seek(scene, Math.round(total * portion)))
  }
  await seek(scene, 0)
  const frameIntervalsMs = []
  const renderMs = []
  let skippedTimelineFrames = 0
  let frame = 0
  const started = await raf()
  let previous = started
  togglePlayback(world, scene)
  try {
    do {
      const tick = await raf()
      world.set(Time, { now: tick, delta: tick - previous })
      const start = performance.now()
      await ready()
      const next = computed.localTime[scene.id()]
      frameIntervalsMs.push(tick - previous)
      renderMs.push(performance.now() - start)
      skippedTimelineFrames += Math.max(0, next - frame - 1)
      previous = tick
      frame = next
    } while (previous - started < Math.min(2000, 1000 * total / frameRate))
  } finally {
    stopPlayback(world, scene)
    world.set(Time, { now: performance.now(), delta: 0 })
    await ready()
  }
  check(frame > 0, 'Runtime playback did not advance')
  return { frameIntervalsMs, renderMs, skippedTimelineFrames, frameRate, finalFrame: frame }
}

globalThis.r4Cycle = async (index) => {
  const spans = []
  const measure = async (name, operation) => {
    const start = clock()
    try { return await operation() } finally { spans.push({ name, start, ms: clock() - start }) }
  }
  const before = resourceCounts()
  const world = createRuntimeWorld(config.projectId)
  const library = setupLibrary()
  let mounted, canvas, audio
  const result = { spans, handlers: {} }
  try {
    canvas = document.createElement('canvas')
    canvas.width = config.height * 16 / 9
    canvas.height = config.height
    document.body.append(canvas)
    audio = new AudioContext()
    world.set(AudioEngine, { context: audio })
    world.set(Library, library)
    world.set(FramePromises, { list: [] })
    world.set(RenderSurface, { canvas, ctx: canvas.getContext('2d'), resolution: 1 })
    await measure('scene.mountAndTransform', () => {
      mounted = mount(config.code, world)
      transformSystem(world)
    })
    const scenes = Array.from(world.query(Scene))
    result.scenes = scenes.map((scene) => {
      const { width, height } = scene.get(Size) ?? {}
      return { width, height }
    })
    check(scenes.length === 5 && result.scenes.every(({ width, height }) => width > 0 && height > 0), 'Expected five real scenes')
    await measure('scene.settle', () => drain(world))
    const { value: asset, start, ms, probes } = await collect(async () => {
      await library.load()
      return library.resolve(config.media)
    })
    spans.push({ name: 'media.libraryLoadAndProbe', start, ms })
    result.mediaProbes = probes
    check(asset.type === 'VIDEO' && asset.height === config.height && asset.duration > 2, 'Staged EP02 media metadata differs')
    result.media = { duration: asset.duration, width: asset.width, height: asset.height, frameRate: asset.frameRate }
    for (const tool of Object.keys(handlers)) {
      const runs = []
      for (let i = 0; i < (index === 'cold' ? 2 : 1); i++) runs.push(await preview(tool, asset, world))
      result.handlers[tool] = runs
    }
    const runtime = await collect(() => runtimePlayback(world, scenes, measure))
    spans.push({ name: 'runtime.playbackAndInteraction', start: runtime.start, ms: runtime.ms })
    result.runtime = { ...runtime.value, probes: runtime.probes }
    result.sourceErrors = Array.from(world.query(SourceError)).length
    result.missingAssetEntities = Array.from(world.query(SourceError)).filter((entity) =>
      /could not resolve media src|outside the staged catalog|no such file/i.test(entity.get(SourceError)?.value ?? '')).length
    result.native = await measure('native.playbackAndSeek', async () => nativePlayback(await asset.handle.getFile(), asset.duration))
  } finally {
    try {
      await measure('cleanup.stopAndDrain', async () => {
        for (const scene of world.query(Scene)) stopPlayback(world, scene)
        await drain(world)
      })
    } finally {
      try {
        await measure('cleanup.mountDispose', () => mounted?.dispose())
      } finally {
        try {
          await measure('cleanup.worldDestroy', () => world.destroy())
        } finally {
          try {
            await measure('cleanup.libraryDispose', () => library.dispose())
          } finally {
            await measure('cleanup.surfacesAndAudio', async () => {
              if (canvas) { canvas.width = 0; canvas.height = 0; canvas.remove() }
              clearVideoTrackCache()
              clearKeyframeIndexCache()
              clearAudioTrackCache()
              if (audio) await audio.close()
            })
            await measure('cleanup.mediaTaskDrain', waitForMediaTasks)
          }
        }
      }
    }
  }
  return { ...result, counters: resourceDelta(before), probeGaps: probeGaps(), offlineViolations: { ...offlineViolations } }
}
