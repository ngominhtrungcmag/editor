// SPDX-License-Identifier: MPL-2.0
import { encodeScene, UnsupportedScene } from './scene.mjs'

export const paintCapabilities = Object.freeze([
  'solid', 'source-over', 'linear', 'radial', 'angular', 'rect-clip', 'rgba8-image', 'rect-mask', 'screen',
])
export const paintFloats = 120
const identity = [1, 0, 0, 1, 0, 0]
const geometryCaps = ['solid', 'source-over']
const fail = (field) => { throw new UnsupportedScene(field) }

function record(value, keys, field) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) fail(field)
}

function number(value, min, max, field) {
  if (!Number.isFinite(value) || value < min || value > max) fail(field)
  return value
}

function array(value, min, max, field) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(field)
  return value
}

function tuple(value, length, min, max, field) {
  return Array.from(array(value, length, length, field), (v) => number(v, min, max, field))
}

function compose([a, b, c, d, e, f], [g, h, i, j, k, l]) {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f]
}

function rows([a, b, c, d, e, f], w = 0, h = 0) {
  return tuple([a, c, e, w, b, d, f, h], 8, -1e6, 1e6, 'paint coordinates')
}

function inverse([a, b, c, d, e, f]) {
  const det = a * d - b * c
  if (Math.abs(det) < 1e-7) fail('singular paint transform')
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]
}

function isPixelAligned([a, b, c, d, e, f], [w, h]) {
  return b === 0 && c === 0 && [e, f, a * w, d * h].every(Number.isInteger)
}

// SceneIR v2 carries only resolved paint placement and local rectangular
// clips. ABI v1 still owns geometry and preserves the ordered batch using
// exact binary paint indices in its red channel.
export function encodePaintScene(scene) {
  record(scene, ['version', 'width', 'height', 'timing', 'capabilities', 'assets', 'nodes'], 'scene fields')
  array(scene.capabilities, paintCapabilities.length, paintCapabilities.length, 'capabilities')
  if (scene.version !== 2 ||
      !paintCapabilities.every((feature, i) => scene.capabilities[i] === feature)) fail('scene capabilities or version')

  const images = []
  const assets = new Map()
  for (const asset of array(scene.assets, 0, 4, 'assets')) {
    record(asset, ['id', 'width', 'height', 'rgba'], 'asset fields')
    const { id, width, height, rgba } = asset
    if (typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(id) || assets.has(id) ||
        !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > 128 || height > 128 || !(rgba instanceof Uint8Array) || rgba.length !== width * height * 4) fail('asset')
    assets.set(id, { width, height, offset: images.length })
    for (let i = 0; i < rgba.length; i += 4) {
      images.push((rgba[i] | rgba[i + 1] << 8 | rgba[i + 2] << 16 | rgba[i + 3] << 24) >>> 0)
    }
  }

  const paints = []
  const blends = []
  let nodes = 0

  function rect(value, matrix) {
    record(value, ['size', 'transform'], 'clip rectangle')
    const size = tuple(value.size, 2, 0.01, 8192, 'clip size')
    const world = compose(matrix, tuple(value.transform, 6, -8192, 8192, 'clip transform'))
    tuple(world, 6, -8192, 8192, 'composed clip transform')
    return { size, world, packed: rows(inverse(world), ...size) }
  }

  function paint(value, stroke, node, matrix, opacity, clips, blend) {
    if (value === null) return null
    const kind = ['solid', 'linear', 'radial', 'angular', 'image'].indexOf(value?.kind)
    if (kind < 0) fail('paint kind')
    const fields = kind === 0 ? ['rgba'] : kind === 4 ? ['asset'] : [kind === 1 ? 'line' : 'ellipse', 'stops']
    record(value, ['kind', 'opacity', ...fields, ...(stroke ? ['width'] : [])], 'paint fields')
    if (stroke) number(value.width, 0.01, 512, 'stroke width')
    const data = new Float32Array(paintFloats)
    data.set([kind, number(value.opacity, 0, 1, 'paint opacity') * opacity, 0, clips.length])
    if (kind === 0) {
      data.set(tuple(value.rgba, 4, 0, 1, 'rgba'), 16)
    } else if (kind === 4) {
      const asset = assets.get(value.asset)
      if (!asset || stroke || node.kind !== 'rect' || matrix[0] !== 1 || matrix[3] !== 1 ||
          !isPixelAligned(matrix, node.size) || node.size[0] !== asset.width || node.size[1] !== asset.height) fail('image placement')
      data.set(rows(inverse(matrix), asset.width, asset.height), 4)
      data[12] = asset.offset
    } else {
      let transform
      if (kind === 1) {
        const [x, y, x2, y2] = tuple(value.line, 4, -8192, 8192, 'gradient line')
        transform = [x2 - x, y2 - y, y - y2, x2 - x, x, y]
      } else {
        transform = tuple(value.ellipse, 6, -8192, 8192, 'gradient ellipse')
      }
      data.set(rows(inverse(compose(matrix, transform))), 4)
      const stops = array(value.stops, 2, 8, 'gradient stops')
      data[2] = stops.length
      let previous = -1
      for (let i = 0; i < stops.length; i++) {
        const stop = tuple(stops[i], 5, 0, 1, 'gradient stop')
        if (i && stop[0] - previous < 1e-5) fail('gradient stop order or separation')
        data[48 + i] = previous = stop[0]
        data.set(stop.slice(1), 16 + i * 4)
      }
    }
    clips.forEach((clip, i) => data.set(clip, 56 + i * 8))
    paints.push(data)
    blends.push(blend)
    return { kind: 'solid', rgba: [paints.length / 256, 0, 0, 1], ...(stroke ? { width: value.width } : {}) }
  }

  function visit(list, matrix, opacity, clips, blend, masked, depth) {
    array(list, 0, 128, 'nodes')
    if (depth > 8 && list.length) fail('depth')
    return Array.from(list, (node) => {
      if (++nodes > 128 || !node || Object.getPrototypeOf(node) !== Object.prototype ||
          !Object.hasOwn(node, 'blend') || !Object.hasOwn(node, 'mask')) fail('node fields or count')
      const { mask, blend: authoredBlend, ...geometry } = node
      if (authoredBlend !== 'inherit' && (authoredBlend !== 'screen' || masked || node.kind !== 'group')) fail('blend')
      const activeBlend = authoredBlend === 'screen' || blend
      const matrixHere = compose(matrix, tuple(node.transform, 6, -8192, 8192, 'transform'))
      tuple(matrixHere, 6, -8192, 8192, 'composed transform')
      const opacityHere = number(node.opacity, 0, 1, 'opacity') * opacity
      const activeClips = clips.concat(Array.from(array(node.clips, 0, 8 - clips.length, 'clips'),
        (clip) => rect(clip, matrixHere).packed))
      if (mask !== null) {
        const bound = rect(mask, matrixHere)
        // A hard pixel-aligned mask commutes with source-over draws at unit group opacity.
        if (node.kind !== 'group' || masked || activeBlend || opacityHere !== 1 || activeClips.length ||
            !isPixelAligned(bound.world, bound.size)) fail('mask compositing')
        activeClips.push(bound.packed)
      }
      geometry.opacity = 1
      geometry.clips = []
      if (node.kind === 'group') {
        geometry.children = visit(node.children, matrixHere, opacityHere, activeClips, activeBlend, masked || mask !== null, depth + 1)
      } else {
        if (!Object.hasOwn(node, 'fill') || !Object.hasOwn(node, 'stroke')) fail('geometry paint fields')
        if (node.kind === 'rect') tuple(node.size, 2, 0.01, 8192, 'size')
        geometry.fill = paint(node.fill, false, node, matrixHere, opacityHere, activeClips, activeBlend)
        geometry.stroke = paint(node.stroke, true, node, matrixHere, opacityHere, activeClips, activeBlend)
      }
      return geometry
    })
  }

  const encoded = encodeScene({
    ...scene, version: 1, capabilities: geometryCaps, assets: [],
    nodes: visit(scene.nodes, identity, 1, [], false, false, 1),
  })
  const table = new Float32Array(Math.max(1, paints.length) * paintFloats)
  paints.forEach((paint, i) => table.set(paint, i * paintFloats))
  return { ...encoded, table, images: Uint32Array.from(images.length ? images : [0]), blends }
}
