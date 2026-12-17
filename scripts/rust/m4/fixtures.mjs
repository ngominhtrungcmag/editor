// SPDX-License-Identifier: MPL-2.0
import { RuntimeDocument } from '@diffusionstudio/reconciler'
import {
  Background, Camera, Computed, FrameRate, LocalTransform, Mode, RenderSurface, Root, createRuntimeWorld,
  motionSystem, playbackSystem, renderSystem, setPlayhead, store, transformSystem,
} from '@diffusionstudio/runtime'

const rgba = (r, g, b, a = 1) => ({ kind: 'solid', rgba: [r / 255, g / 255, b / 255, a] })
const red = rgba(255, 0, 0, 0.5)
const blue = rgba(0, 0, 255)
const green = rgba(25, 200, 75)
const stroke = { ...rgba(230, 170, 30, 0.8), width: 2 }

const fixtures = [
  { name: 'integer', width: 79, height: 64, frame: 5, nodes: [
    { id: 'opaque', kind: 'rect', x: 8, y: 6, size: [27, 23], fill: rgba(15, 182, 100), end: 6 },
    { id: 'expired', kind: 'rect', x: 48, y: 12, size: [20, 20], fill: blue, end: 5 },
  ] },
  { name: 'overlap', width: 96, height: 80, frame: 5, nodes: [
    { id: 'red', kind: 'rect', x: 8, y: 8, size: [48, 46], fill: red },
    { id: 'outer', kind: 'group', x: 24, y: 20, opacity: 0.5, children: [
      { id: 'inner', kind: 'group', x: 8, y: 8, children: [
        { id: 'blue', kind: 'rect', size: [46, 42], fill: blue },
      ] },
    ] },
  ] },
  { name: 'curves', width: 145, height: 96, frame: 5, nodes: [
    { id: 'transformed', kind: 'group', x: 19, y: 9, rotation: 12, scaleX: 1.1, opacity: 0.85, children: [
      { id: 'ellipse', kind: 'ellipse', size: [69, 55], fill: green, stroke },
      { id: 'polygon', kind: 'path', x: 33, y: 17, size: [66, 50], fill: rgba(60, 110, 240, 0.7),
        stroke: { ...rgba(150, 35, 190, 0.9), width: 4 }, points: [[3, 11], [51, 1], [64, 21], [48, 47], [11, 42]] },
    ] },
  ] },
]

const fps = 30

function mountFixture({ name, width, height, frame, nodes }) {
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

  function append(parent, tag, props) {
    const node = doc.createElement(tag)
    for (const [name, value] of Object.entries(props)) doc.setProperty(node, name, value)
    doc.insertNode(parent, node)
    return node
  }

  const scene = append(doc.stage, 'Scene', { width, height, end: 1 })
  function paint(parent, value, tag) {
    if (!value) return
    const [r, g, b, opacity] = value.rgba
    const color = '#' + [r, g, b].map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')
    append(parent, tag, { color, opacity, ...(value.width ? { width: value.width } : {}) })
  }

  // Closed, local-coordinate line paths are generated directly for the real
  // SVG parser. The scaffold scene clips to the output bounds.
  function mount(parent, source) {
    const { id, kind, x = 0, y = 0, rotation = 0, scaleX = 1, opacity = 1, start = 0, end = 30 } = source
    const props = { id, x, y, rotation, scaleX, opacity, start: start / fps, end: end / fps }
    if (source.size) [props.width, props.height] = source.size
    if (kind === 'path') props.d = 'M' + source.points.map((p) => p.join(' ')).join(' L') + ' Z'
    const node = append(parent, kind[0].toUpperCase() + kind.slice(1), props)
    paint(node, source.fill, 'SolidPaint')
    paint(node, source.stroke, 'Stroke')
    return { node, source, children: source.children?.map((child) => mount(node, child)) }
  }
  const mounted = nodes.map((node) => mount(scene, node))
  function update() {
    setPlayhead(world, scene.entity, frame)
    playbackSystem(world)
    motionSystem(world)
    transformSystem(world)
  }
  update()

  function snapshot() {
    const local = store(world, LocalTransform)
    const computed = store(world, Computed)
    // The fixture producer owns the closed authoring vocabulary. Capture
    // resolved ECS transforms, opacity and timing using its stable IDs.
    function capture({ node, source, children }, order) {
      const index = node.entity.id()
      const { id, kind, fill = null, stroke = null, points } = source
      const common = {
        id, kind, order, transform: ['a', 'b', 'c', 'd', 'e', 'f'].map((key) => local[key][index]),
        timing: { start: computed.start[index], end: computed.end[index] },
        opacity: computed.opacity[index], clips: [], text: null,
      }
      return children ? { ...common, children: children.map(capture) } : {
        ...common, fill, stroke, ...(points ? { points } : { size: [computed.width[index], computed.height[index]] }),
      }
    }
    return {
      version: 1, width, height, timing: { frame, fps }, capabilities: ['solid', 'source-over'], assets: [],
      nodes: mounted.map(capture),
    }
  }

  function canvasFrame() {
    if (world.get(Mode).value !== 'offline-video') throw new Error('oracle must render offline')
    renderSystem(world)
    const { data } = ctx.getImageData(0, 0, width, height)
    // WebGPU resolves premultiplied RGBA. Compare in that representation
    // to avoid magnifying rounding noise at very low alpha.
    for (let i = 0; i < data.length; i += 4) {
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c] * data[i + 3] / 255)
    }
    return data
  }

  return { name, snapshot, canvasFrame, dispose() { doc.dispose(); world.destroy() } }
}

export const openFixtures = () => fixtures.map(mountFixture)
