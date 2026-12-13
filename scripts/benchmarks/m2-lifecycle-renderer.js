// SPDX-License-Identifier: MPL-2.0
import { getRuntimeDocument, mount } from '@diffusionstudio/reconciler'
import {
  Computed, FrameRate, HitRegions, Keyframe, Name, RenderSurface, Root, Scene, Source, Time, Tickers,
  buildTimelineLayers, childrenOf, createRuntimeWorld, getActiveEntity, motionSystem, playbackSystem,
  renderSystem, resetCamera, setPlayhead, store, syncInteractiveState, transformSystem,
} from '@diffusionstudio/runtime'
import { getDocumentEditor } from '../../apps/web/src/engine/editor'
import { getEditHistory } from '../../apps/web/src/engine/history'
import { setInspectEntries } from '../../apps/web/src/engine/inspect'
import { RULER_HEIGHT } from '../../apps/web/src/engine/timeline/config'
import { createTimelineController } from '../../apps/web/src/engine/timeline/controller'
import { getNodeHeight } from '../../apps/web/src/engine/timeline/layout'
import { TimelineSurface } from '../../apps/web/src/engine/timeline/surface'
import { timelineSystem } from '../../apps/web/src/engine/timeline/timeline'
import { ensureTimelineView, getScrollX, setResolution } from '../../apps/web/src/engine/timeline/view'
import { store as settings } from '../../apps/web/src/init'
import { check } from './m2-values.js'

const canvas = document.querySelector('#stage')
const timeline = document.querySelector('#timeline-canvas')
const world = createRuntimeWorld('m2-lifecycle')
world.set(RenderSurface, { canvas, ctx: canvas.getContext('2d'), resolution: 1 })
world.set(FrameRate, { value: 60 })
world.add(TimelineSurface)
resetCamera(world)

const live = () => world.entities.filter((entity) => entity.isAlive()).length
const emptyCount = live()
const controller = createTimelineController(world)
const editor = getDocumentEditor(world)
const history = getEditHistory(world)
const rows = (nodes) => nodes.flatMap((node) => [node, ...rows(node.children)])
const name = (entity) => entity?.get(Name)?.value
const source = (entity) => entity?.get(Source)?.value
let mounted, lastHit

function frame() {
  world.set(Time, { now: world.get(Time)?.now ?? 0, delta: 0 })
  world.get(HitRegions).list.length = 0
  playbackSystem(world)
  motionSystem(world)
  transformSystem(world)
  renderSystem(world)
  timelineSystem(world)
}

function eventAt(x, y) {
  const { left, top } = timeline.getBoundingClientRect()
  return { clientX: left + x, clientY: top + y }
}

function hitAt(point) {
  return controller.nodesAt(new MouseEvent('contextmenu', point))
}

function disposeProject() {
  mounted?.dispose()
  mounted = undefined
  setInspectEntries(world, [])
  history.reset()
  timelineSystem(world)
  if (lastHit) check(hitAt(lastHit).length === 0, 'disposed clip still owns a timeline hit')
  lastHit = undefined
  const remaining = live()
  const tickers = world.get(Tickers).size
  const scenes = world.query(Scene).length
  const roots = childrenOf(world, world.get(Root)).length
  check(remaining === emptyCount && !tickers && !scenes && !roots, 'entities or tickers survived disposal')
  let registryError
  try {
    getRuntimeDocument(world)
  } catch (error) {
    registryError = error.message
  }
  check(registryError === 'The requested world has no runtime document', 'document survived disposal')
  return { remaining, tickers, scenes, roots, registryError }
}

function readKeyframe(expected) {
  const scene = getActiveEntity(world)
  const hero = childrenOf(world, scene).find((entity) => source(entity) === 'index.tsx:hero')
  const keyframe = world.query(Keyframe).find((entity) => source(entity) === 'index.tsx:hero-c')
  check(keyframe?.get(Keyframe).value === expected, 'unexpected keyframe value')
  setPlayhead(world, scene, 24)
  frame()
  const sampled = store(world, Computed).positionY[hero.id()]
  check(sampled === expected, 'edited keyframe endpoint was not sampled')
  return { source: source(keyframe), value: expected, sampled }
}

window.m2Lifecycle = {
  start() {
    const mathSetting = settings.get('experimental.rust.math')
    check(mathSetting === null, 'expected isolated default math setting')
    controller.mount()
    controller.attachCanvas()
    return { mathSetting, emptyCount }
  },
  async open(code, project, expected) {
    const cleanup = disposeProject()
    mounted = mount(code, world)
    setInspectEntries(world, mounted.inspect)
    const scenes = childrenOf(world, world.get(Root))
    check(scenes.length === 2, 'expected two project scenes')
    for (const scene of scenes) ensureTimelineView(world, scene)
    syncInteractiveState(world)
    const scene = getActiveEntity(world)
    check(name(scene) === project, 'wrong active project scene')
    check(!history.canUndo() && !history.canRedo(), 'history carried over between projects')
    setResolution(world, scene, 2)
    const layers = rows(buildTimelineLayers(world, scene))
    const index = layers.findIndex(({ entity }) => name(entity) === project + '-track')
    check(index >= 0, 'project-specific clip row missing')
    const clip = layers[index].entity
    const y = RULER_HEIGHT + layers.slice(0, index).reduce((sum, row) => sum + getNodeHeight(row), 0) + 12
    const x = (50 - getScrollX(world, scene)) * 2
    const hits = []
    for (let i = 0; i < 16; i++) {
      const timestamp = await new Promise(requestAnimationFrame)
      const point = eventAt(x + i, y)
      document.body.dispatchEvent(new PointerEvent('pointermove', point))
      frame()
      const found = hitAt(point)
      check(found.length === 1 && found[0] === clip, 'unexpected timeline hit in ' + project)
      hits.push({ timestamp, x: x + i, y, id: clip.id(), source: source(clip) })
      lastHit = point
    }
    return { project, cleanup, hits, keyframe: readKeyframe(expected) }
  },
  edit(action, expected) {
    const edits = []
    const unsubscribe = editor.onEdit(({ kind, source, name, value }) => {
      check(kind === 'prop', 'unexpected keyframe edit event')
      edits.push({ kind: 'set', source, props: { [name]: value } })
    })
    try {
      if (action === 'edit') {
        const keyframe = world.query(Keyframe).find((entity) => source(entity) === 'index.tsx:hero-c')
        editor.editProperty(keyframe, 'value', expected)
      } else {
        check(action === 'undo' ? history.canUndo() : history.canRedo(), 'missing history entry')
        history[action]()
      }
      return { edits, keyframe: readKeyframe(expected), history: [history.canUndo(), history.canRedo()] }
    } finally {
      unsubscribe()
    }
  },
  dispose: disposeProject,
  stop() {
    disposeProject()
    controller.detachCanvas()
    controller.unmount()
    world.destroy()
    delete window.m2Lifecycle
  },
}
