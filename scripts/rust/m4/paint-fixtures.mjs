// SPDX-License-Identifier: MPL-2.0
import { RuntimeDocument } from '@diffusionstudio/reconciler'
import {
  AssetId, Background, Camera, Computed, FrameRate, ImageDecoderHandle, LocalTransform, Mode,
  RenderSurface, Root, Skew, createRuntimeWorld, getGradientEllipseMatrix, getLinearGradientLine,
  motionSystem, playbackSystem, renderSystem, setPlayhead, store, transformSystem,
} from '@diffusionstudio/runtime'
import { paintCapabilities } from './paint-scene.mjs'

const fps = 30
const solid = (r, g, b, a = 1) => ({ kind: 'solid', rgba: [r, g, b, a] })
const stops = [
  [0.12, 1, 0.12, 0.2, 0.23], [0.46, 0.05, 0.78, 0.85, 0.82], [0.91, 0.77, 0.38, 0.1, 0.58],
]
const linear = { kind: 'linear', stops, props: { x1: 0.12, y1: -0.02, x2: 0.91, y2: 0.67 } }
const radial = { kind: 'radial', stops, props: { cx: 0.43, cy: 0.48, rx: 0.52, ry: 0.31, rotation: 24 } }
const angular = {
  kind: 'angular', stops: [[0, ...stops[0].slice(1)], ...stops, [1, ...stops[0].slice(1)]],
  props: { cx: 0.48, cy: 0.49, rx: 0.44, ry: 0.36, rotation: 33 },
}
const rect = (id, x, y, size, fill, props = {}) => ({ kind: 'rect', id, x, y, size, fill, ...props })
const group = (id, children, props = {}) => ({ kind: 'group', id, children, ...props })

const gradients = [
  rect('linear', 8, 7, [65, 47], linear, { opacity: 0.88 }),
  rect('radial', 81, 8, [67, 50], radial, { kind: 'ellipse' }),
  rect('angular', 153, 10, [67, 48], angular),
  rect('stroke', 33, 71, [86, 26], null, { stroke: { ...linear, width: 8 } }),
  rect('expired', 174, 75, [33, 20], solid(1, 1, 1), { end: 5 }),
]
const clipped = [group('outer', [
  group('inner', [rect('clipped-paint', 0, 0, [95, 75], radial)], {
    x: 5, y: 11, rotation: -14, skew: 13, clip: { x: 8, y: 4, size: [66, 56], rotation: 7 },
  }),
], {
  x: 126, y: 20, scaleX: -1, skew: -16, rotation: 27,
  clip: { x: 4, y: 7, size: [79, 61], rotation: -7 },
})]
const composited = [
  rect('image', 8, 8, [36, 32], { kind: 'image' }),
  group('hard-mask', [
    rect('mask-a', 0, 0, [78, 62], solid(0.12, 0.67, 0.28, 0.72)),
    rect('mask-b', 18, 9, [68, 41], linear),
  ], { x: 51, y: 9, mask: { x: 10, y: 8, size: [52, 45] } }),
  rect('backdrop', 131, 8, [62, 59], solid(0.26, 0.36, 0.83, 0.73)),
  group('screen', [
    rect('screen-a', 0, 0, [54, 28], solid(0.85, 0.15, 0.32, 0.73)),
    rect('screen-b', 11, 11, [44, 30], linear),
  ], { x: 145, y: 15, blend: 'screen', opacity: 0.84 }),
  rect('foreground', 159, 39, [32, 13], solid(0.16, 0.8, 0.17, 0.63)),
]

function mountFixture({ name, width, height, nodes, probes, frames = 1 }) {
  const world = createRuntimeWorld(name)
  const doc = new RuntimeDocument(world)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  world.set(RenderSurface, { canvas, ctx, resolution: 1 })
  world.set(Mode, { value: 'offline-video' })
  world.set(FrameRate, { value: fps })
  world.get(Root).set(Camera, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
  world.get(Root).set(Background, { value: 0xcc22ff })

  function append(parent, tag, props = {}) {
    const node = doc.createElement(tag)
    for (const [key, value] of Object.entries(props)) if (value !== undefined) doc.setProperty(node, key, value)
    doc.insertNode(parent, node)
    return node
  }

  const scene = append(doc.stage, 'Scene', { width, height, end: 2 })
  const assets = []
  let image
  const css = (values) => '#' + values.slice(0, 3)
    .map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')

  function mountPaint(parent, paint) {
    const opacity = paint.opacity ?? 1
    if (paint.kind === 'solid') return append(parent, 'SolidPaint', { color: css(paint.rgba), opacity: paint.rgba[3] * opacity })
    if (paint.kind === 'image') {
      if (!image) {
        image = new OffscreenCanvas(36, 32)
        const context = image.getContext('2d')
        context.fillStyle = 'rgba(238,73,42,0.52)'
        context.fillRect(2, 2, 16, 22)
        context.fillStyle = 'rgba(44,183,235,0.78)'
        context.fillRect(13, 10, 19, 18)
        const rgba = new Uint8Array(context.getImageData(0, 0, image.width, image.height).data)
        assets.push({ id: 'decoded-fixture', width: image.width, height: image.height, rgba })
      }
      const target = append(parent, 'ImagePaint', { opacity, objectFit: 'fill' })
      // Provide an already-decoded local frame through the production decoder slot.
      target.entity.add(AssetId, ImageDecoderHandle)
      target.entity.set(AssetId, { value: assets[0].id })
      target.entity.set(ImageDecoderHandle, {
        assetId: assets[0].id, ready: true, failed: false, getBitmap: () => image, dispose() {},
      })
      return target
    }
    const gradient = append(parent, paint.kind[0].toUpperCase() + paint.kind.slice(1) + 'GradientPaint', { opacity, ...paint.props })
    const stopNodes = paint.stops.map(([offset, r, g, b, a]) =>
      append(gradient, 'ColorStop', { offset, color: css([r, g, b]), opacity: a }))
    return { gradient, stopNodes }
  }

  function mount(parent, source) {
    const { kind, id, x, y, size, rotation, scaleX, opacity, skew, start = 0, end = 30, clip, mask, fill, stroke, blend } = source
    const node = append(parent, kind[0].toUpperCase() + kind.slice(1), {
      id, x, y, width: size?.[0], height: size?.[1], rotation, scaleX, opacity, blendMode: blend, start: start / fps, end: end / fps,
    })
    if (skew) { node.entity.add(Skew); node.entity.set(Skew, { x: skew, y: 0 }) }
    const mountedFill = fill && mountPaint(node, fill)
    const mountedStroke = stroke && mountPaint(append(node, 'Stroke', { width: stroke.width }), stroke)
    function mountRect(kind, shape) {
      const holder = append(node, kind)
      const bounds = append(holder, 'Rect', {
        x: shape.x, y: shape.y, width: shape.size[0], height: shape.size[1], rotation: shape.rotation,
      })
      if (kind === 'Mask') mountPaint(bounds, solid(1, 1, 1))
      return bounds
    }
    return {
      node, source, mountedFill, mountedStroke,
      clipNode: clip && mountRect('ClipPath', clip),
      maskNode: mask && mountRect('Mask', mask),
      children: source.children?.map((child) => mount(node, child)),
    }
  }
  const mounted = nodes.map((node) => mount(scene, node))
  let currentFrame

  function update(frame) {
    if (frame === currentFrame) return
    currentFrame = frame
    setPlayhead(world, scene.entity, frame)
    playbackSystem(world)
    motionSystem(world)
    transformSystem(world)
  }

  function snapshot(frame = 5) {
    update(frame)
    const local = store(world, LocalTransform)
    const computed = store(world, Computed)
    const matrix = (store, index) => ['a', 'b', 'c', 'd', 'e', 'f'].map((key) => store[key][index])
    const size = (index) => [computed.width[index], computed.height[index]]
    const bounds = ({ entity }) => ({ transform: matrix(local, entity.id()), size: size(entity.id()) })
    const rgba = (id) => [computed.color[id] >> 16 & 255, computed.color[id] >> 8 & 255, computed.color[id] & 255]
      .map((v) => v / 255).concat(computed.opacity[id])
    function paint(source, mounted, w, h) {
      if (!source) return null
      const { kind, width } = source
      const shape = { kind, opacity: 1, ...(width ? { width } : {}) }
      if (kind === 'image') return { ...shape, asset: assets[0].id, opacity: computed.opacity[mounted.entity.id()] }
      if (kind === 'solid') return { ...shape, rgba: rgba(mounted.entity.id()) }
      const fill = mounted.gradient.entity
      shape.opacity = computed.opacity[fill.id()]
      shape.stops = mounted.stopNodes.map(({ entity }) => [computed.stopOffset[entity.id()], ...rgba(entity.id())])
      if (kind === 'linear') {
        const { start, end } = getLinearGradientLine(world, fill, w, h)
        shape.line = [start.x, start.y, end.x, end.y]
      } else {
        const { a, b, c, d, e, f } = getGradientEllipseMatrix(world, fill, w, h)
        shape.ellipse = [a, b, c, d, e, f]
      }
      return shape
    }
    function capture(entry, order) {
      const { node, source, children, clipNode, maskNode, mountedFill, mountedStroke } = entry
      const index = node.entity.id()
      const common = {
        kind: source.kind, id: source.id, order, transform: matrix(local, index),
        opacity: computed.opacity[index], timing: { start: computed.start[index], end: computed.end[index] },
        blend: source.blend ?? 'inherit', clips: clipNode ? [bounds(clipNode)] : [], mask: maskNode ? bounds(maskNode) : null, text: null,
      }
      if (children) return { ...common, children: children.map(capture) }
      const dimensions = size(index)
      return {
        ...common, size: dimensions,
        fill: paint(source.fill, mountedFill, ...dimensions), stroke: paint(source.stroke, mountedStroke, ...dimensions),
      }
    }
    return { version: 2, width, height, timing: { frame, fps }, capabilities: paintCapabilities, assets, nodes: mounted.map(capture) }
  }

  function canvasFrame(frame = 5) {
    update(frame)
    if (world.get(Mode).value !== 'offline-video') throw new Error('oracle must render offline')
    renderSystem(world)
    const { data } = ctx.getImageData(0, 0, width, height)
    for (let i = 0; i < data.length; i += 4) {
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c] * data[i + 3] / 255)
    }
    return data
  }
  return { name, frames, probes, snapshot, canvasFrame, dispose() { doc.dispose(); world.destroy() } }
}

export const openPaintFixtures = () => [
  { name: 'gradients', width: 233, height: 105, nodes: gradients, probes: [[32, 25], [107, 27], [181, 25], [75, 71], [183, 81, 0]] },
  { name: 'nested-clips', width: 158, height: 139, nodes: clipped, probes: [[59, 40], [14, 10, 0], [102, 26, 0]] },
  { name: 'image-mask-screen', width: 211, height: 81, nodes: composited,
    probes: [[17, 18], [25, 24], [8, 8, 0], [55, 12, 0], [71, 28], [90, 32], [153, 23], [169, 48], [195, 49]] },
  { name: 'long-mixed', width: 896, height: 480, frames: 24, probes: [[32, 25], [183, 81, 0]],
    nodes: Array.from({ length: 9 }, (_, i) => group('tile-' + i, gradients.map((node) => ({
      ...node, id: node.id + '-' + i, end: node.end === 5 ? 5 : 14 + i,
    })), { x: (i % 3) * 295, y: Math.floor(i / 3) * 152 })) },
  { name: 'multiply-fallback', width: 211, height: 81,
    nodes: composited.map((node) => node.id === 'screen' ? { ...node, blend: 'multiply' } : node) },
].map(mountFixture)
