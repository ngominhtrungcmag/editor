// SPDX-License-Identifier: MPL-2.0
import { getRuntimeDocument, mount } from '@diffusionstudio/reconciler'
import {
  ClipDragOrigin, Computed, Culled, Expanded, FrameRate, HitRegions, ItemIndex, LocalTransform, Name,
  Position, Root, Scene, Selected, Size, Source, Time, Tickers, WorldBounds, WorldTransform,
  RenderSurface, buildTimelineLayers, childrenOf, createRuntimeWorld, isNodeEntity, motionSystem,
  playbackSystem, renderSystem, resetCamera, setCamera, setActive, setPlayhead, shuttlePlayback, isPointerInEntity,
  stopPlayback, store, syncInteractiveState, togglePlayback, transformSystem,
} from '@diffusionstudio/runtime'
import { getDocumentEditor, isPendingSource } from '../../apps/web/src/engine/editor'
import { getEditHistory } from '../../apps/web/src/engine/history'
import { setInspectEntries } from '../../apps/web/src/engine/inspect'
import { splitAtPlayhead } from '../../apps/web/src/engine/split'
import { createTimelineController } from '../../apps/web/src/engine/timeline/controller'
import { getNodeHeight, getRowsHeight } from '../../apps/web/src/engine/timeline/layout'
import { findSnapDelta, findSnapFrame, getSnapFrames } from '../../apps/web/src/engine/timeline/snapping'
import { beginTrim, applyTrim } from '../../apps/web/src/engine/timeline/drag'
import { TimelineSurface } from '../../apps/web/src/engine/timeline/surface'
import { timelineSystem } from '../../apps/web/src/engine/timeline/timeline'
import { ensureTimelineView, getResolution, getScrollX, getScrollY, setResolution } from '../../apps/web/src/engine/timeline/view'
import { RULER_HEIGHT } from '../../apps/web/src/engine/timeline/config'
import { store as settings } from '../../apps/web/src/init'
import { prepareAudio, runAudio } from './m2-audio.js'
import { check, digest, digestValue } from './m2-values.js'

const stage = document.querySelector('#stage')
const ctx = stage.getContext('2d')
const oracleCanvas = document.createElement('canvas')
const oracleCtx = oracleCanvas.getContext('2d', { willReadFrequently: true })
const timeline = document.querySelector('#timeline-canvas')
const raf = () => new Promise(requestAnimationFrame)
async function nextFrame(previous, fps) {
  let timestamp = await raf()
  while (timestamp - previous < 0.75 * 1000 / fps) timestamp = await raf()
  return timestamp
}
const arm = location.pathname.split('/').pop().replace('.html', '')
const heap = () => performance.memory?.usedJSHeapSize
const source = (entity) => entity.get(Source)?.value
const name = (entity) => entity.get(Name)?.value

let project, audio, current
const counters = {}
if (__M2_COUNTS__) globalThis.m2Count = (key, amount = 1) => {
  counters[key] = (counters[key] ?? 0) + amount
}
const countSnapshot = () => __M2_COUNTS__ ? { ...counters } : undefined

function frame(world, delta, metrics) {
  world.set(Time, { now: (world.get(Time)?.now ?? 0) + delta, delta })
  world.get(HitRegions).list.length = 0
  if (!metrics) {
    playbackSystem(world)
    motionSystem(world)
    transformSystem(world)
    renderSystem(world)
    timelineSystem(world)
    return
  }
  const start = performance.now()
  playbackSystem(world)
  const play = performance.now()
  motionSystem(world)
  const motion = performance.now()
  transformSystem(world)
  const transform = performance.now()
  renderSystem(world)
  const render = performance.now()
  timelineSystem(world)
  metrics.push([play - start, motion - play, transform - motion, render - transform, performance.now() - render])
}

function open(code, spec) {
  const world = createRuntimeWorld('m2')
  stage.width = spec.width
  stage.height = spec.height
  world.set(FrameRate, { value: spec.fps })
  world.set(RenderSurface, { canvas: stage, ctx, resolution: 1 })
  world.add(TimelineSurface)
  resetCamera(world)
  const liveBefore = live(world)
  const start = performance.now()
  const mounted = mount(code, world)
  const mountMs = performance.now() - start
  setInspectEntries(world, mounted.inspect)
  const scenes = childrenOf(world, world.get(Root)).filter((entity) => entity.has(Scene))
  check(scenes.length === 2, 'expected two scenes')
  for (const scene of scenes) ensureTimelineView(world, scene)
  const [scene, second] = scenes
  const controller = createTimelineController(world)
  controller.mount()
  controller.attachCanvas()
  setResolution(world, scene, 2)
  const editor = getDocumentEditor(world)
  const history = getEditHistory(world)
  history.reset()
  syncInteractiveState(world)
  frame(world, 0)
  return { world, scene, second, controller, mounted, editor, history, liveBefore, mountMs }
}

function live(world) {
  return world.entities.filter((entity) => entity.isAlive()).length
}

function close({ world, controller, mounted, liveBefore }) {
  controller.detachCanvas()
  controller.unmount()
  mounted.dispose()
  setInspectEntries(world, [])
  let registered = false
  try {
    registered = Boolean(getRuntimeDocument(world))
  } catch (error) {
    check(error.message === 'The requested world has no runtime document', error.message)
  }
  const remaining = live(world)
  const tickers = world.get(Tickers).size
  const scenes = world.query(Scene).length
  const roots = childrenOf(world, world.get(Root)).length
  world.destroy()
  check(!registered && remaining === liveBefore && !tickers && !scenes && !roots, 'world leaked after disposal')
  return { remaining, tickers, scenes, roots }
}

function pointer(type, x, y) {
  const { left, top } = timeline.getBoundingClientRect()
  const destination = type === 'pointerdown' ? timeline : document.body
  destination.dispatchEvent(new PointerEvent(type, { clientX: left + x, clientY: top + y, button: 0 }))
}

function wheel(options) {
  timeline.dispatchEvent(new WheelEvent('wheel', { cancelable: true, clientX: 460, ...options }))
}

function rowList(nodes) {
  return nodes.flatMap((node) => [node, ...rowList(node.children)])
}

function rowState(world, scene) {
  const rows = buildTimelineLayers(world, scene)
  const one = ({ entity, kind, expanded, expandable, children }) =>
    [entity.id(), source(entity), kind, expanded, expandable, getNodeHeight({ entity, kind }), children.map(one)]
  return [getRowsHeight(rows), rows.map(one)]
}

function times(world, entities) {
  const computed = store(world, Computed)
  return entities.map((entity) => {
    const id = entity.id()
    return [computed.start[id], computed.end[id], computed.origin[id]]
  })
}

async function state(world) {
  const values = store(world, Computed)
  const local = store(world, LocalTransform)
  const matrix = store(world, WorldTransform)
  const bounds = store(world, WorldBounds)
  const read = (columns, id) => Object.keys(columns).map((key) => columns[key][id])
  const tree = (entity) => {
    const id = entity.id()
    return [
      id, source(entity) && isPendingSource(source(entity)) ? ['pending', id] : source(entity),
      name(entity), entity.get(ItemIndex)?.value, entity.has(Culled),
      read(local, id), read(matrix, id), read(bounds, id),
      values.localTime[id], values.visibility[id], values.positionX[id], values.positionY[id], values.opacity[id],
      values.start[id], values.end[id], values.origin[id],
      childrenOf(world, entity).map(tree),
    ]
  }
  const hits = world.get(HitRegions).list.map(({ target }) =>
    [target.kind, target.kind === 'entity' ? target.id.id() : target.id, target.quad])
  return digestValue([tree(world.get(Root)), hits])
}

async function pixels(world) {
  oracleCanvas.width = stage.width
  oracleCanvas.height = stage.height
  world.set(RenderSurface, { canvas: oracleCanvas, ctx: oracleCtx, resolution: 1 })
  try {
    renderSystem(world)
    return await digest(oracleCtx.getImageData(0, 0, stage.width, stage.height).data)
  } finally {
    world.set(RenderSurface, { canvas: stage, ctx, resolution: 1 })
  }
}

async function workflow() {
  const { world, scene, second, controller, mounted, editor, history } = current
  const { spec } = project
  const rows = rowList(buildTimelineLayers(world, scene))
  const selection = rows.map((row) => row.entity).filter((entity) => /^track-\d+$/.test(name(entity)))
  check(selection.length === Math.min(32, spec.count), 'missing drag tracks')
  editor.select(selection)
  history.reset()
  const original = times(world, selection)
  check(world.query(Selected).length === selection.length, 'incorrect selection size')
  const anchor = selection[0]
  const y = RULER_HEIGHT + rows.slice(0, rows.findIndex(({ entity }) => entity === anchor))
    .reduce((total, row) => total + getNodeHeight(row), 0) + 12
  const x = (original[0][0] + 20 - getScrollX(world, scene)) * getResolution(world, scene)
  const steps = []
  const schedule = []
  const starts = []
  const record = () => frame(world, 0, steps)
  pointer('pointermove', x, y)
  record()
  const canvasRect = timeline.getBoundingClientRect()
  const hit = controller.nodesAt(new MouseEvent('contextmenu', { clientX: canvasRect.left + x, clientY: canvasRect.top + y }))
  check(hit.length === 1 && hit[0] === anchor, 'pointer did not hit the selected clip at ' + [x, y])
  history.beginGesture()
  const workflowStart = performance.now()
  pointer('pointerdown', x, y)
  record()
  const dragStart = performance.now()
  let previous = await raf()
  let setup = true
  for (const offset of [14, 20, 24, 18, 30, 34, 38, 26, 32, 36, 42, 48]) {
    const tick = await nextFrame(previous, spec.fps)
    const start = performance.now()
    pointer('pointermove', x + offset, y)
    record()
    const moving = world.query(ClipDragOrigin).length
    check(moving === (setup ? 1 : selection.length), 'selection did not enter the drag')
    setup = false
    starts.push(times(world, [anchor])[0][0])
    schedule.push(['drag', tick - previous, start - tick, performance.now() - start])
    previous = tick
  }
  const dragMs = performance.now() - dragStart
  const snap = findSnapDelta(world, getResolution(world, scene), 24)
  pointer('pointerup', x + 48, y)
  record()
  record()
  history.endGesture()
  check(world.query(ClipDragOrigin).length === 0, 'drag did not close')
  const moved = times(world, selection)
  check(moved.every(([start], i) => start !== original[i][0]), 'drag did not move all selected tracks')
  history.undo()
  const undone = times(world, selection)
  history.redo()
  const redone = times(world, selection)
  check(JSON.stringify(original) === JSON.stringify(undone), 'drag undo mismatch')
  check(JSON.stringify(moved) === JSON.stringify(redone), 'drag redo mismatch')

  const seekStart = performance.now()
  wheel({ deltaY: 180 })
  wheel({ deltaX: 40 })
  wheel({ deltaY: -80, ctrlKey: true })
  const view = [getScrollX(world, scene), getScrollY(world, scene), getResolution(world, scene)]
  check(view[1] > 0 && view[2] !== 2, 'scroll or zoom did not update the timeline')
  pointer('pointermove', 130, 8)
  record()
  pointer('pointerdown', 130, 8)
  record()
  pointer('pointermove', 190, 8)
  record()
  const scrub = store(world, Computed).localTime[scene.id()]
  check(scrub > 0, 'ruler scrub did not seek')
  pointer('pointerup', 190, 8)
  record()
  const inspect = mounted.inspect.find((entry) => entry.name === 'shift')
  const reactiveStart = performance.now()
  const writesBefore = counters.propertyWrites ?? 0
  if (!spec.static) inspect.set(true)
  const reactiveWrites = __M2_COUNTS__ ? (counters.propertyWrites ?? 0) - writesBefore : undefined
  const reactiveMs = performance.now() - reactiveStart

  setPlayhead(world, scene, 0)
  togglePlayback(world, scene)
  previous = await raf()
  const playbackFrames = []
  for (let i = 0; i < 30; i++) {
    const tick = await nextFrame(previous, spec.fps)
    const start = performance.now()
    frame(world, 1000 / spec.fps, steps)
    schedule.push(['playback', tick - previous, start - tick, performance.now() - start])
    playbackFrames.push(store(world, Computed).localTime[scene.id()])
    previous = tick
  }
  stopPlayback(world, scene)
  check(playbackFrames.at(-1) === 30, 'playback did not advance to frame 30')
  const workflowMs = performance.now() - workflowStart
  const seekMs = performance.now() - seekStart
  const counts = countSnapshot()
  const golden = await edgeCases(world, scene, second, editor)
  return {
    metrics: { workflowMs, dragMs, seekMs, reactiveMs, mountMs: current.mountMs,
      stepOrder: ['playback', 'motion', 'transform', 'render', 'timeline'],
      steps, schedule, heapUsedBytes: heap(), counts, reactiveWrites },
    golden: { original, starts, moved, undone, redone, snap, scrub, view, playbackFrames, ...golden },
  }
}

async function edgeCases(world, scene, second, editor) {
  const hero = childrenOf(world, scene).find((entity) => name(entity) === 'hero')
  const sequence = childrenOf(world, scene).find((entity) => name(entity) === 'sequence')
  const [lead, tail] = childrenOf(world, sequence).filter(isNodeEntity)
  const surface = world.get(TimelineSurface)
  const values = store(world, Computed)
  const layout = [await digestValue(rowState(world, scene)), await digestValue(rowState(world, second))]
  editor.editProperty(hero, 'expanded', false)
  editor.editProperty(hero, 'clipHeight', 64)
  check(!hero.has(Expanded), 'collapse did not update the trait')
  layout.push(await digestValue(rowState(world, scene)))
  editor.editProperty(hero, 'expanded', true)
  const motion = []
  for (const seek of [0, 1, 12, 13, 24, 25, 24, 13, 1, 0, 13]) {
    setPlayhead(world, scene, seek)
    frame(world, 0)
    motion.push([seek, values.localTime[hero.id()], values.positionY[hero.id()], values.opacity[hero.id()]])
  }
  check(motion[0][2] === 24 && motion[4][2] === 100, 'keyframe exact endpoint mismatch')
  const states = [await state(world)]
  const bounds = store(world, WorldBounds)
  const id = hero.id()
  const center = { x: (bounds.minX[id] + bounds.maxX[id]) / 2, y: (bounds.minY[id] + bounds.maxY[id]) / 2 }
  const hit = [isPointerInEntity(world, hero, center), isPointerInEntity(world, hero, { x: -10, y: -10 })]
  check(hit[0] && !hit[1], 'hero hit region mismatch')
  const images = [await pixels(world)]
  shuttlePlayback(world, scene, -1)
  frame(world, 1000 / project.spec.fps)
  const reverseFrame = values.localTime[scene.id()]
  stopPlayback(world, scene)
  editor.select([lead])
  beginTrim(world, lead)
  const resolution = getResolution(world, scene)
  const trimSurface = { ...surface, pointer: { position: { state: 'pressing', deltaX: resolution * 8 } } }
  applyTrim(world, trimSurface, lead, 'out', resolution)
  frame(world, 0)
  const overlap = times(world, [lead, tail])
  setPlayhead(world, scene, 2)
  const snapFrames = getSnapFrames(world)
  const adjacent = snapFrames.slice().sort((a, b) => a - b)
  const left = adjacent[0]
  const right = adjacent[1]
  const midpoint = (left + right) / 2
  const tie = findSnapFrame(world, 2, midpoint)
  check(tie === snapFrames.find((frame) => frame === left || frame === right), 'snap tie encounter order changed')
  const splitFrame = overlap[0][0] + 8
  setPlayhead(world, scene, overlap[0][0])
  frame(world, 0)
  check(splitAtPlayhead(world).length === 0, 'split at clip start should do nothing')
  setPlayhead(world, scene, splitFrame)
  frame(world, 0)
  const split = splitAtPlayhead(world)
  check(split.length === 1 && isPendingSource(source(split[0])), 'expected one pending split tail')
  const splitTimes = times(world, [lead, ...split, tail])
  setActive(world, second)
  setCamera(world, { e: -project.spec.width - 100 })
  setPlayhead(world, second, 24)
  syncInteractiveState(world)
  frame(world, 0)
  states.push(await state(world))
  images.push(await pixels(world))
  check(new Set(images).size === 2, 'scenes should render different pixels')
  return { layout, motion, states, hit, images, reverseFrame, overlap, tie, splitTimes }
}

window.m2 = {
  async prepare(spec, code) {
    project = { spec, code }
    audio = spec.count ? undefined : await prepareAudio(spec)
    check(settings.get('experimental.rust.math') === null, 'expected isolated default math setting')
  },
  open() {
    if (__M2_COUNTS__) for (const name of Object.keys(counters)) delete counters[name]
    if (project.spec.count) current = open(project.code, project.spec)
  },
  run() {
    return project.spec.count ? workflow() : runAudio(arm, project.spec, audio)
  },
  close() {
    if (!current) return
    const result = close(current)
    current = undefined
    return result
  },
  clear() {
    project = audio = undefined
  },
  source(code, edited) {
    const test = open(code, project.spec)
    try {
      const hero = childrenOf(test.world, test.scene).find((entity) => name(entity) === 'hero')
      if (edited) {
        check(hero.get(Position).x === 71 && hero.get(Size).width === 32, 'reopen lost the edited expression')
        return { x: hero.get(Position).x, width: hero.get(Size).width, source: source(hero) }
      }
      const edits = []
      const unsubscribe = test.editor.onEdit((edit) => edits.push(edit))
      test.editor.editProperty(hero, 'x', 71)
      test.history.undo()
      check(hero.get(Position).x === 25, 'source undo did not restore hero x')
      test.history.redo()
      check(hero.get(Position).x === 71, 'source redo did not restore hero x')
      unsubscribe()
      return edits.map(({ source, name, value }) => ({ kind: 'set', source, props: { [name]: value } }))
    } finally {
      close(test)
    }
  },
}
