// SPDX-License-Identifier: MPL-2.0
import { getRuntimeDocument, mount } from '@diffusionstudio/reconciler'
import { createImageEncoder, encodePng } from '@diffusionstudio/encoder'
import {
  FramePromises, FrameRate, ItemIndex, Loop, Name, Position, RenderSurface, Root, Scene, Size,
  Source, Tickers, buildTimelineLayers, childrenOf, createRuntimeWorld, getActiveEntity, getEntityChildren,
} from '@diffusionstudio/runtime'
import { createCapture } from '../../apps/web/src/engine/capture'
import { getDocumentEditor } from '../../apps/web/src/engine/editor'
import { getEditHistory } from '../../apps/web/src/engine/history'
import { setInspectEntries } from '../../apps/web/src/engine/inspect'
import { getRowsHeight } from '../../apps/web/src/engine/timeline/layout'
import { store } from '../../apps/web/src/init'
import { createEditWriter } from '../../apps/web/src/projects/edits'
import { compileProject } from '../../apps/web/src/projects/host'

const check = (condition, message) => {
  if (!condition) throw Error(message)
}
const equal = (actual, expected, label) =>
  check(JSON.stringify(actual) === JSON.stringify(expected),
    label + ': expected ' + JSON.stringify(expected) + ', received ' + JSON.stringify(actual))
const nameOf = (entity) => entity.get(Name)?.value
const sourceOf = (entity) => entity.get(Source)?.value
const mathFlag = 'experimental.rust.math'

let world, dir, mounted, editor, history, writer, unsubscribe, emptyCount
const session = {
  start(projectDir) {
    equal(store.get(mathFlag), null, 'isolated default math setting')
    dir = projectDir
    world = createRuntimeWorld('mount-parity')
    const canvas = document.createElement('canvas')
    world.set(RenderSurface, { canvas, ctx: canvas.getContext('2d'), resolution: 1 })
    world.set(FramePromises, { list: [] })
    world.set(FrameRate, { value: 30 })
    emptyCount = world.entities.filter((entity) => entity.isAlive()).length
    editor = getDocumentEditor(world)
    history = getEditHistory(world)
    return { mathSetting: store.get(mathFlag), mathEnabled: store.get(mathFlag) === true, emptyCount }
  },
  async load() {
    session.dispose()
    const result = await compileProject(dir)
    check(result.ok, result.error)
    mounted = mount(result.code, world)
    setInspectEntries(world, mounted.inspect)
    history.reset()
    writer = createEditWriter(dir, world)
    unsubscribe = editor.onEdit((edit) => writer.push(edit))
    check(!history.canUndo() && !history.canRedo(), 'fresh mount must reset history')
    return result.code
  },
  dispose() {
    unsubscribe?.()
    writer?.dispose()
    mounted?.dispose()
    unsubscribe = writer = mounted = undefined
    setInspectEntries(world, [])
    return empty()
  },
  inspect(x, rearranged = false) {
    return inspect(x, rearranged)
  },
  reactive(x) {
    const before = Object.fromEntries(namedPaths().map(([path, entity]) => [path, entity]))
    preview(true)
    const moved = inspect(x, true)
    const after = Object.fromEntries(namedPaths())
    for (const [path, entity] of Object.entries(before)) equal(after[path], entity, 'keyed identity ' + path)
    preview(false)
    const restored = inspect(x)
    for (const [path, entity] of Object.entries(after)) {
      if (!Object.hasOwn(before, path)) check(!entity.isAlive(), 'removed keyed entity survived ' + path)
    }
    return { moved, restored }
  },
  change(action, x) {
    if (action === 'edit') {
      editor.editProperty(namedPaths().find(([path]) => path === 'main/hero')[1], 'x', x)
    } else {
      check(action === 'undo' ? history.canUndo() : history.canRedo(), 'missing ' + action + ' step')
      history[action]()
    }
    equal([history.canUndo(), history.canRedo()], [action !== 'undo', action === 'undo'], 'history state')
    return inspect(x)
  },
  async frames(sceneName, moving = false, structural = false) {
    const frames = [0, 12, 24]
    const captures = {}
    for (const scene of getEntityChildren(world, world.get(Root))) {
      const name = nameOf(scene)
      if (sceneName && name !== sceneName) continue
      const capture = await createCapture(world, scene, { dir })
      try {
        const encoder = await createImageEncoder(capture.world, { frames })
        const hashes = []
        let initialLeft
        const result = await encoder.renderFrames(async (frame, canvas, timecode) => {
          equal([canvas.width, canvas.height], [192, 144], 'canvas dimensions')
          const rgb = name === 'main' ? [255, 255, 255] : [255, 255, 0]
          const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
          let colored = 0
          let magenta = 0
          let left = canvas.width
          for (let i = 0; i < pixels.length; i += 4) {
            if (structural && pixels[i] === 255 && pixels[i + 1] === 0 && pixels[i + 2] === 255) magenta++
            if (pixels[i] === rgb[0] && pixels[i + 1] === rgb[1] && pixels[i + 2] === rgb[2]) {
              colored++
              if (moving) left = Math.min(left, (i / 4) % canvas.width)
            }
          }
          check(colored >= 200, 'fixture color missing in frame ' + frame + ' of ' + name)
          if (moving) {
            initialLeft ??= left
            equal(left - initialLeft, frame, 'ticker-driven pixel offset in ' + name)
          }
          if (structural) equal(magenta, frame === 12 ? 192 : 0, 'conditional pixels in ' + name)
          const png = await encodePng(canvas)
          const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', png)),
            (byte) => byte.toString(16).padStart(2, '0')).join('')
          hashes.push({ frame, timecode, hash, colored, ...(moving ? { left } : {}),
            ...(structural ? { magenta } : {}) })
        })
        if (result.type === 'error') throw result.error
        check(result.type === 'success', 'capture canceled for ' + nameOf(scene))
        equal(hashes.map(({ frame }) => frame), frames, 'captured frames')
        equal(new Set(hashes.map(({ hash }) => hash)).size, frames.length, 'timed rectangles change every PNG')
        captures[name] = hashes
      } finally {
        capture.dispose()
      }
    }
    if (sceneName) equal(Object.keys(captures), [sceneName], 'selected scene capture')
    return captures
  },
  failure(code) {
    session.dispose()
    let error
    try {
      mounted = mount(code, world)
    } catch (caught) {
      error = caught.message
    }
    equal(error, 'mount-parity intentional render failure', 'failed mount message')
    return { error, empty: empty() }
  },
  repeat(code, count, x) {
    for (let i = 0; i < count; i++) {
      mounted = mount(code, world)
      equal(world.query(Scene).length, 2, 'remount scene count')
      equal(world.get(Tickers).size, 1, 'remount ticker count')
      preview(true)
      inspect(x, true)
      session.dispose()
    }
    return empty()
  },
  stop() {
    session.dispose()
    world.destroy()
    world = editor = history = dir = undefined
  },
}

function empty() {
  equal(world.entities.filter((entity) => entity.isAlive()).length, emptyCount, 'live entity count after teardown')
  equal(childrenOf(world, world.get(Root)).length, 0, 'stage children after teardown')
  equal(world.query(Scene).length, 0, 'scenes after teardown')
  equal(world.get(Tickers).size, 0, 'ticker count after teardown')
  let error
  try {
    getRuntimeDocument(world)
  } catch (caught) {
    error = caught.message
  }
  equal(error, 'The requested world has no runtime document', 'document registry after teardown')
  return { liveEntities: emptyCount, roots: 0, tickers: 0, documentRegistered: false }
}

function preview(value) {
  const [entry] = mounted.inspect
  equal(mounted.inspect.map(({ file, name, initial }) => [file, name, initial]),
    [['index.tsx', 'rearranged', false]], 'compiled inspect entry')
  entry.set(value)
  equal(entry.get(), value, 'reactive preview')
  equal(entry.committed(), false, 'preview does not commit input')
}

function namedPaths(parent = world.get(Root), prefix = '') {
  return getEntityChildren(world, parent).flatMap((entity) => {
    const path = prefix + nameOf(entity)
    return [[path, entity], ...namedPaths(entity, path + '/')]
  })
}

function inspect(x, rearranged) {
  const root = world.get(Root)
  const [main, second] = getEntityChildren(world, root)
  equal(world.query(Scene).length, 2, 'two scenes')
  equal(sourceOf(getActiveEntity(world)), 'index.tsx:main', 'active scene')
  const paths = namedPaths()
  const order = rearranged ? ['b', 'c', 'a'] : ['a', 'b']
  const colors = rearranged ? ['blue', 'green', 'red'] : ['red', 'blue']
  equal(paths.map(([path]) => path), [
    'main', 'main/hero', 'main/outer',
    ...order.flatMap((row) => ['main/outer/' + row, ...colors.map((color) => 'main/outer/' + row + '/' + color)]),
    'second', 'second/marker', 'second/early', 'second/middle',
  ], 'authored hierarchy')
  equal(new Set(paths.map(([, entity]) => entity.id())).size, paths.length, 'unique live entity IDs')
  const hero = paths[1][1]
  equal(hero.get(Position)?.x, x, 'live hero x')
  equal(hero.get(Size)?.width, 32, 'evaluated width expression')
  const tree = (parent) => getEntityChildren(world, parent).map((entity, offset, siblings) => {
    const name = nameOf(entity)
    const authoredId = order.includes(name) ? 'row' : colors.includes(name) ? 'cell' : name
    equal(sourceOf(entity), 'index.tsx:' + authoredId, 'source ID for ' + name)
    // shortcut: removal can leave index gaps, require contiguous indices only if removal reindexes.
    const index = entity.get(ItemIndex)?.value
    check(Number.isInteger(index) && index > (siblings[offset - 1]?.get(ItemIndex)?.value ?? -1),
      'indices must preserve sibling order for ' + name)
    equal(entity.has(Loop), authoredId === 'row' || authoredId === 'cell', 'loop stamp for ' + name)
    return { id: entity.id(), source: sourceOf(entity), name, index, position: entity.get(Position), children: tree(entity) }
  })
  const byName = (nodes) => nodes.map((node) => [nameOf(node.entity), byName(node.children)])
  const timeline = (nodes) => nodes.map(({ entity, kind, expanded, expandable, children }) => {
    equal(kind, 'geometry', 'timeline row kind')
    equal([expanded, expandable], [children.length > 0, children.length > 0], 'timeline expansion')
    return { id: entity.id(), name: nameOf(entity), kind, expanded, expandable, children: timeline(children) }
  })
  const mainRows = buildTimelineLayers(world, main)
  const secondRows = buildTimelineLayers(world, second)
  equal(byName(mainRows), [
    ['outer', [...order].reverse().map((row) => [row, [...colors].reverse().map((color) => [color, []])])],
    ['hero', []],
  ], 'main timeline order')
  equal(byName(secondRows), [['middle', []], ['early', []], ['marker', []]], 'second timeline order')
  const heights = [getRowsHeight(mainRows), getRowsHeight(secondRows)]
  equal(heights, [40 * (2 + order.length * (colors.length + 1)), 120], 'exact timeline heights')
  return { x, tree: tree(root), rows: [timeline(mainRows), timeline(secondRows)], heights }
}

window.mountParity = session
