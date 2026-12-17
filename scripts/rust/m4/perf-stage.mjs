// SPDX-License-Identifier: MPL-2.0
import { RuntimeDocument } from '@diffusionstudio/reconciler'
import {
  Background, Camera, Computed, FrameRate, HitRegions, LocalTransform, Mode, RenderSurface, Root,
  createRuntimeWorld, motionSystem, playbackSystem, renderSystem, setPlayhead, store, transformSystem,
} from '@diffusionstudio/runtime'

const goldenColors = [[34, 180, 92], [230, 94, 54], [51, 96, 225]]
const hex = (rgb) => '#' + rgb.map((n) => n.toString(16).padStart(2, '0')).join('')
export const background = [24 / 255, 32 / 255, 48 / 255, 1]
const duration = 4

export function openStage(spec, project) {
  const world = createRuntimeWorld('m4-perf-' + project)
  const doc = new RuntimeDocument(world)
  try {
    const surfaces = [false, true].map(() => {
      const canvas = document.createElement('canvas')
      canvas.width = spec.width
      canvas.height = spec.height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Canvas 2D unavailable')
      return { canvas, ctx, resolution: 1 }
    })
    let surface = surfaces[0]
    world.set(RenderSurface, surface)
    world.set(FrameRate, { value: spec.fps })
    const root = world.get(Root)
    root.set(Camera, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
    root.set(Background, { value: 0x182030 })

    function append(parent, tag, props) {
      const node = doc.createElement(tag)
      for (const [key, value] of Object.entries(props)) doc.setProperty(node, key, value)
      doc.insertNode(parent, node)
      return node
    }

    const cols = Math.ceil(Math.sqrt(spec.nodes * 16 / 9))
    const cellWidth = Math.floor((spec.width - 20) / cols)
    const cellHeight = Math.floor((spec.height - 20) / Math.ceil(spec.nodes / cols))
    const scenes = [0, 1].map((sceneIndex) => {
      const prefix = `p${project}-s${sceneIndex}`
      const scene = append(doc.stage, 'Scene', { width: spec.width, height: spec.height, end: duration })
      const outer = append(scene, 'Group', { x: 4, y: 4, end: duration })
      const translation = append(outer, 'KeyframeTrack', { property: 'x' })
      append(translation, 'Keyframe', { time: 0, value: 4 })
      append(translation, 'Keyframe', { time: 1, value: 8 })
      append(translation, 'Keyframe', { time: 2, value: 4 })
      const groups = []
      for (let i = 0; i < spec.nodes; i += 32) {
        const group = append(outer, 'Group', { x: 2, y: 2, end: duration })
        const children = []
        for (let j = i; j < Math.min(i + 32, spec.nodes); j++) {
          const rgb = goldenColors[(j + sceneIndex + project) % goldenColors.length]
          const rect = append(group, 'Rect', {
            x: 4 + j % cols * cellWidth, y: 4 + Math.floor(j / cols) * cellHeight,
            width: cellWidth - 6, height: cellHeight - 6, end: duration,
          })
          let fill = { kind: 'solid', rgba: [...rgb.map((c) => c / 255), 1] }
          if (spec.mixed && j % 8 === 0) {
            const paint = append(rect, 'SurfacePaint', {})
            paint.element.width = paint.element.height = 16
            const texture = paint.element.getContext('2d')
            texture.fillStyle = hex(rgb)
            texture.fillRect(0, 0, 16, 16)
            texture.fillStyle = '#f2d296'
            texture.fillRect(0, 0, 8, 8)
            texture.fillRect(8, 8, 8, 8)
            fill = { kind: 'texture' }
          } else if (spec.mixed && j % 8 === 1) {
            const paint = append(rect, 'LinearGradientPaint', { x1: 0, x2: 1, y1: 0, y2: 1 })
            append(paint, 'ColorStop', { offset: 0, color: hex(rgb) })
            append(paint, 'ColorStop', { offset: 1, color: '#f2d296' })
            fill = { kind: 'gradient' }
          } else {
            append(rect, 'SolidPaint', { color: hex(rgb) })
          }
          if (spec.mixed && j % 8 === 2) {
            const track = append(rect, 'KeyframeTrack', { property: 'rotation' })
            append(track, 'Keyframe', { time: 0, value: 0 })
            append(track, 'Keyframe', { time: 1, value: 24 })
            append(track, 'Keyframe', { time: 2, value: 0 })
          }
          children.push({ node: rect, id: `${prefix}-r${j}`, fill })
        }
        groups.push({ node: group, id: `${prefix}-g${i}`, children })
      }
      return { scene, tree: [{ node: outer, id: prefix, children: groups }] }
    })
    const computed = store(world, Computed)
    const local = store(world, LocalTransform)
    const hits = world.get(HitRegions).list
    let active
    let frame
    function update(index, nextFrame, capture) {
      if (active !== index) {
        for (const [i, { scene }] of scenes.entries()) doc.setProperty(scene, 'hidden', index !== i)
        active = index
      }
      const nextSurface = surfaces[Number(capture)]
      if (surface !== nextSurface) {
        surface = nextSurface
        world.set(RenderSurface, surface)
      }
      frame = nextFrame
      hits.length = 0
      world.set(Mode, { value: capture ? 'offline-video' : 'realtime' })
      setPlayhead(world, scenes[active].scene.entity, frame)
      playbackSystem(world)
      motionSystem(world)
      transformSystem(world)
    }
    function snapshot() {
      function visit({ node, id, children, fill }, order) {
        const i = node.entity.id()
        const common = {
          id, order, kind: children ? 'group' : 'rect',
          transform: [local.a[i], local.b[i], local.c[i], local.d[i], local.e[i], local.f[i]],
          timing: { start: computed.start[i], end: computed.end[i] },
          opacity: computed.opacity[i], clips: [], text: null,
        }
        return children ? { ...common, children: children.map(visit) } : {
          ...common, fill, stroke: null, size: [computed.width[i], computed.height[i]],
        }
      }
      return {
        version: 1, width: surface.canvas.width, height: surface.canvas.height, timing: { frame, fps: spec.fps },
        capabilities: spec.mixed ? ['solid', 'source-over', 'gradient', 'texture'] : ['solid', 'source-over'],
        assets: [], nodes: scenes[active].tree.map(visit),
      }
    }
    return {
      get canvas() { return surface.canvas },
      update, snapshot,
      render: () => renderSystem(world),
      read() {
        const { canvas, ctx } = surface
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data
      },
      resize(width, height) {
        for (const { canvas } of surfaces) {
          canvas.width = width
          canvas.height = height
        }
      },
      dispose() {
        doc.dispose()
        world.destroy()
        for (const { canvas } of surfaces) {
          canvas.remove()
          canvas.width = canvas.height = 0
        }
      },
    }
  } catch (error) {
    doc.dispose()
    world.destroy()
    throw error
  }
}
