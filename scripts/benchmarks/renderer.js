// SPDX-License-Identifier: MPL-2.0
import { mount } from '@diffusionstudio/reconciler'
import {
  createRuntimeWorld,
  RenderSurface,
  FramePromises,
  FrameRate,
  Scene,
  Source,
  ItemIndex,
  childrenOf,
  buildTimelineLayers,
  transformSystem,
} from '@diffusionstudio/runtime'
import { createImageEncoder, encodePng } from '@diffusionstudio/encoder'
import { getRowsHeight } from '../../apps/web/src/engine/timeline/layout'

function createReplayWorld() {
  const world = createRuntimeWorld('fixture')
  const canvas = document.createElement('canvas')
  world.set(RenderSurface, {
    canvas,
    ctx: canvas.getContext('2d'),
    resolution: 1,
  })
  world.set(FramePromises, { list: [] })
  world.set(FrameRate, { value: 30 })
  return { world, canvas }
}

async function replay(code, svg, count, changedCode, compare = false) {
  const { world, canvas } = createReplayWorld()
  const timing = {}
  const time = async (name, fn) => {
    const start = performance.now()
    const value = await fn()
    timing[name] = performance.now() - start
    return value
  }
  let mounted
  try {
    if (changedCode === undefined) {
      mounted = await time('reconcile', () => mount(code, world))
    } else {
      mounted = mount(code, world)
      const start = performance.now()
      await time('reload.dispose', () => mounted.dispose())
      mounted = undefined
      if (world.query(Scene).length !== 0) throw Error('scene leaked after dispose')
      mounted = await time('reload.mount', () => mount(changedCode, world))
      timing['reload.total'] = performance.now() - start
    }
    await time('transform', () => transformSystem(world))
    const [scene] = world.query(Scene)
    let layers
    const height = await time('timeline.layout', () => {
      layers = buildTimelineLayers(world, scene)
      return getRowsHeight(layers)
    })
    if (!(height >= count * 28)) throw Error('missing rows ' + height)
    const image = new Image()
    image.src = 'data:image/svg+xml,' + encodeURIComponent(svg)
    await time('media.decode', () => image.decode())
    await time('capture', async () => {
      const encoder = await createImageEncoder(world, { frames: [0] })
      const result = await encoder.renderFrames(async () => {})
      if (result.type !== 'success') throw result.error
    })
    const png = await time('encode', () => encodePng(canvas))
    if (canvas.width !== 1920 || png.length < 10000) throw Error('blank frame')
    const hash = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', png)),
      (n) => n.toString(16).padStart(2, '0'),
    ).join('')
    if (!__MOUNT_PROFILE__ || !compare) return { hash, timing }
    const key = (entity) => [entity.id(), entity.get(Source)?.value, entity.get(ItemIndex)?.value]
    const tree = (entity) => [key(entity), childrenOf(world, entity).map(tree)]
    const rows = (nodes) => nodes.map((node) => [key(node.entity), node.kind, rows(node.children)])
    return { hash, timing, tree: tree(scene), rows: rows(layers) }
  } finally {
    await time('dispose', () => {
      mounted?.dispose()
      world.destroy()
    })
  }
}

window.replay = replay
window.reload = (original, changed, svg, count) => replay(original, svg, count, changed)

if (__MOUNT_PROFILE__) {
  let world
  let mounted
  let phase
  let measurements
  window.mountProbe = {
    count(name, amount = 1) {
      if (measurements) phase.counts[name] = (phase.counts[name] ?? 0) + amount
    },
    time(name, fn) {
      const start = performance.now()
      try {
        return fn()
      } finally {
        if (measurements) phase.spans[name] = performance.now() - start
      }
    },
  }
  window.profileStep = async (step, code, detailed) => {
    if (step === 'create') {
      world = createReplayWorld().world
      return
    }
    if (step === 'mount') {
      measurements = detailed ? {} : undefined
      phase = { counts: {}, spans: {} }
      if (measurements) measurements.mount = phase
      const start = performance.now()
      mounted = mount(code, world)
      return performance.now() - start
    }
    if (step === 'dispose') {
      phase = { counts: {}, spans: {} }
      if (measurements) measurements.dispose = phase
      const start = performance.now()
      mounted.dispose()
      const ms = performance.now() - start
      mounted = undefined
      if (world.query(Scene).length) throw Error('scene leaked after dispose')
      return { ms, measurements }
    }
    world.destroy()
    world = undefined
  }
}
