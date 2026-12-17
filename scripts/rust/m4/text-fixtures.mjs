// SPDX-License-Identifier: MPL-2.0
import { RuntimeDocument } from '@diffusionstudio/reconciler'
import {
  Background, Camera, Computed, FrameRate, Mode, RenderSurface, Root, TextCache, WorldTransform,
  createRuntimeWorld, motionSystem, playbackSystem, renderSystem, setPlayhead, store, transformSystem,
} from '@diffusionstudio/runtime'
import { drawOnto } from '../../../packages/runtime/src/utils/surface.ts'
import { renderText } from '../../../packages/runtime/src/utils/text.ts'

const samples = [
  { name: 'vietnamese', chars: 'Tiếng Việt • Tôi yêu tiếng Việt', fontSize: 24 },
  { name: 'emoji-fallback', chars: 'Emoji 👩🏽‍💻 🇻🇳 ❤️ 日本語', fontFamily: 'M4 Missing Family', fontSize: 26 },
  { name: 'mixed-style', chars: 'Thử kiểu chữ: đậm và nghiêng', fontSize: 24, opacity: 0.65,
    range: { start: 14, end: 28, fontWeight: 750, fontStyle: 'italic', color: '#ffb139' },
    stroke: { color: '#6844cc', width: 2, opacity: 0.8 } },
  { name: 'wrapped-center', chars: 'Tiếng Việt xuống dòng theo chiều rộng được đặt', width: 228,
    fontSize: 22, letterSpacing: 1.25, leading: 1.45, textAlign: 'center' },
  { name: 'kerned-right', chars: 'AVATAR To Wa\nTiếng Việt', width: 455, fontSize: 32,
    leading: 1.2, textAlign: 'right' },
]

const bandHeight = 116
const padding = 8

function surface(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas 2D unavailable')
  return { canvas, ctx, resolution: 1 }
}

function premultiplied({ ctx, canvas }) {
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3] / 255
    for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(pixels[i + c] * alpha)
  }
  return pixels
}

export function openTextFixture(name) {
  // The fixture vocabulary is closed. Bands give every node its own padded,
  // nonoverlapping destination, with different slot order in the atlas.
  const long = name === 'long'
  const width = long ? 1024 : 503
  const content = long ? [...samples, ...samples.slice(0, 3)] : samples
  const height = content.length * bandHeight
  const oracle = surface(width, height)
  const atlas = surface(width, height)
  const world = createRuntimeWorld(name)
  const doc = new RuntimeDocument(world)
  world.set(RenderSurface, oracle)
  world.set(Mode, { value: 'offline-video' })
  world.set(FrameRate, { value: 30 })
  world.get(Root).set(Camera, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
  world.get(Root).set(Background, { value: 0xcc22ff })

  function append(parent, tag, props) {
    const node = doc.createElement(tag)
    for (const [key, value] of Object.entries(props)) doc.setProperty(node, key, value)
    doc.insertNode(parent, node)
    return node
  }

  const scene = append(doc.stage, 'Scene', { width, height, end: 1 })
  const nodes = content.map(({ name: label, chars, range, stroke, ...style }, i) => {
    const y = i * bandHeight
    const id = label + '-' + i
    const node = append(scene, 'Text', {
      id, x: padding, y: y + padding, width: width - 2 * padding, height: bandHeight - 2 * padding,
      fontFamily: 'Inter', color: '#36d7c7', ...style,
      ...(name === 'rotated' && i === 0 ? { rotation: 5 } : {}),
    })
    doc.insertNode(node, doc.createTextNode(long && !style.width ? chars + '   ' + chars : chars))
    if (range) append(node, 'TextRange', range)
    if (stroke) append(node, 'Stroke', stroke)
    return { label, id, node, chars, y, sourceY: height - y - bandHeight }
  })

  setPlayhead(world, scene.entity, 5)
  playbackSystem(world)
  motionSystem(world)
  transformSystem(world)
  const matrix = store(world, WorldTransform)
  const computed = store(world, Computed)
  const transform = (eid) => ['a', 'b', 'c', 'd', 'e', 'f'].map((key) => matrix[key][eid])
  const supported = nodes.every(({ node, y }) => {
    const eid = node.entity.id()
    const expected = [1, 0, 0, 1, padding, y + padding]
    return computed.opacity[eid] >= 0 && computed.opacity[eid] <= 1 && computed.visibility[eid] > 0 &&
      transform(eid).every((value, i) => value === expected[i])
  })
  const tiles = nodes.map(({ y, sourceY }) => ({ y, sourceY, height: bandHeight }))
  return {
    name, width, height, tiles, supported,
    regions: nodes.map(({ id, y }) => ({ id, y, height: bandHeight })),
    canvas() {
      renderSystem(world)
      return premultiplied(oracle)
    },
    sceneIR() {
      return {
        version: 1, width, height, timing: { frame: 5, fps: 30 }, capabilities: ['solid', 'source-over'], assets: [],
        nodes: nodes.map(({ id, node, chars }, order) => ({
          id, order, kind: 'text', transform: transform(node.entity.id()), timing: { start: 0, end: 30 },
          opacity: computed.opacity[node.entity.id()], clips: [], text: chars, size: [1, 1], fill: null, stroke: null,
        })),
      }
    },
    rasterize() {
      const { ctx } = atlas
      ctx.clearRect(0, 0, width, height)
      drawOnto(ctx, () => {
        for (const { node, sourceY } of nodes) {
          ctx.save()
          try {
            ctx.beginPath()
            ctx.rect(0, sourceY, width, bandHeight)
            ctx.clip()
            ctx.translate(padding, sourceY + padding)
            ctx.globalAlpha = computed.opacity[node.entity.id()]
            renderText(world, node.entity)
          } finally {
            ctx.restore()
          }
        }
      })
      return premultiplied(atlas)
    },
    layout() {
      const { tokens } = store(world, TextCache)
      return Object.fromEntries(nodes.map(({ id, node }) => [id,
        tokens[node.entity.id()].map((line) => ({
          x: line[0].line.offsetX, y: line[0].line.offsetY, height: line[0].line.height,
          runs: line.map(({ chars, width, ranges }) => ({ chars, width, styles: ranges.length })),
        })),
      ]))
    },
    dispose() { doc.dispose(); world.destroy() },
  }
}
