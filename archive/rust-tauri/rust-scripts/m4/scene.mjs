// SPDX-License-Identifier: MPL-2.0
export class UnsupportedScene extends Error {}

const identity = [1, 0, 0, 1, 0, 0]
const clear = [0, 0, 0, 0]
const kinds = ['rect', 'ellipse', 'path']
const features = ['solid', 'source-over']
const invalid = (field) => { throw new UnsupportedScene(field) }

function record(value, keys, field) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) {
    invalid(field)
  }
}

function number(value, min, max, field) {
  if (!Number.isFinite(value) || value < min || value > max) invalid(field)
  return value
}

function integer(value, min, max, field) {
  if (!Number.isInteger(value)) invalid(field)
  return number(value, min, max, field)
}

function array(value, min, max, field) {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(field)
  return value
}

function tuple(value, arity, min, max, field) {
  return Array.from(array(value, arity, arity, field), (n) => number(n, min, max, field))
}

function compose([a, b, c, d, e, f], [g, h, i, j, k, l]) {
  return [
    a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j,
    a * k + c * l + e, b * k + d * l + f,
  ]
}

// SceneIR v1 is a trusted producer's plain-data snapshot of one resolved frame.
// Validate every node, including inactive nodes, before submitting any draws.
export function encodeScene(scene) {
  record(scene, ['version', 'width', 'height', 'timing', 'capabilities', 'assets', 'nodes'], 'scene fields')
  if (scene.version !== 1) invalid('scene version')
  const width = integer(scene.width, 1, 1024, 'width')
  const height = integer(scene.height, 1, 1024, 'height')
  record(scene.timing, ['frame', 'fps'], 'scene timing')
  const frame = integer(scene.timing.frame, 0, 1e9, 'frame')
  number(scene.timing.fps, 1, 240, 'fps')
  array(scene.assets, 0, 0, 'assets')
  const caps = array(scene.capabilities, features.length, features.length, 'capabilities')
  if (!features.every((cap, i) => cap === caps[i])) invalid('capabilities')

  const ids = new Set()
  const records = []
  function visit(nodes, parentMatrix, parentOpacity, depth) {
    array(nodes, 0, 128, 'nodes')
    if (depth > 8 && nodes.length) invalid('depth')
    for (let order = 0; order < nodes.length; order++) {
      const node = nodes[order]
      const group = node?.kind === 'group'
      record(node, [
        'id', 'order', 'kind', 'transform', 'timing', 'opacity', 'clips', 'text',
        ...(group ? ['children'] : node?.kind === 'path' ? ['points', 'fill', 'stroke'] : ['size', 'fill', 'stroke']),
      ], 'node fields')
      if (ids.size >= 128 || typeof node.id !== 'string' || node.id.length > 64 ||
          !/^[A-Za-z0-9._:-]+$/.test(node.id) || ids.has(node.id)) invalid('node id or count')
      ids.add(node.id)
      if (node.order !== order) invalid('node order')
      array(node.clips, 0, 0, 'clips')
      if (node.text !== null) invalid('text')
      record(node.timing, ['start', 'end'], 'node timing')
      const start = integer(node.timing.start, 0, 1e9, 'start')
      const end = integer(node.timing.end, start + 1, 1e9, 'end')
      const matrix = compose(parentMatrix, tuple(node.transform, 6, -8192, 8192, 'transform'))
      tuple(matrix, 6, -8192, 8192, 'composed transform')
      if (Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]) < 1e-7) invalid('singular transform')
      const opacity = number(node.opacity, 0, 1, 'opacity') * parentOpacity * Number(frame >= start && frame < end)
      if (group) {
        visit(node.children, matrix, opacity, depth + 1)
        continue
      }
      const kind = kinds.indexOf(node.kind)
      if (kind < 0) invalid('node kind')
      const points = kind === 2
        ? Array.from(array(node.points, 3, 32, 'path points'), (point) => tuple(point, 2, -8192, 8192, 'point'))
        : []
      const geometry = kind === 2 ? points.flat() : tuple(node.size, 2, 0.01, 8192, 'size')
      const fill = paint(node.fill, opacity, false)
      const stroke = paint(node.stroke, opacity, true)
      records.push(kind, ...matrix, ...fill, ...stroke, node.stroke?.width ?? 0, points.length, ...geometry)
    }
  }
  visit(scene.nodes, identity, 1, 1)
  return { width, height, input: new Float64Array(records) }
}

function paint(value, opacity, stroke) {
  if (value === null) return clear
  record(value, stroke ? ['kind', 'rgba', 'width'] : ['kind', 'rgba'], 'paint fields')
  if (value.kind !== 'solid') invalid('paint kind')
  if (stroke) number(value.width, 0.01, 512, 'stroke width')
  const rgba = tuple(value.rgba, 4, 0, 1, 'rgba')
  rgba[3] *= opacity
  return rgba
}
