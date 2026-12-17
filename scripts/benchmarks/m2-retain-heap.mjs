// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'

export function heapGraph({ snapshot: { meta }, nodes, edges, strings }) {
  const nf = meta.node_fields
  const ef = meta.edge_fields
  const [type, name, id, size, edgeCount] = ['type', 'name', 'id', 'self_size', 'edge_count'].map(key => nf.indexOf(key))
  const [kind, label, target] = ['type', 'name_or_index', 'to_node'].map(key => ef.indexOf(key))
  assert(![type, name, id, size, edgeCount, kind, label, target].includes(-1), 'unsupported V8 heap schema')
  const nodeTypes = meta.node_types[type]
  const edgeTypes = meta.edge_types[kind]
  const count = nodes.length / nf.length
  const offsets = new Uint32Array(count + 1)
  for (let i = 0; i < count; i++) offsets[i + 1] = offsets[i] + nodes[i * nf.length + edgeCount] * ef.length
  assert.equal(offsets[count], edges.length, 'invalid heap edge count')
  const node = i => {
    const j = i * nf.length
    return { type: nodeTypes[nodes[j + type]], name: strings[nodes[j + name]].slice(0, 120),
      id: nodes[j + id], selfBytes: nodes[j + size] }
  }
  const sizes = () => {
    const result = new Map()
    for (let i = 0; i < nodes.length; i += nf.length) result.set(nodes[i + id], nodes[i + size])
    return result
  }
  function compare(previous) {
    const parent = new Int32Array(count).fill(-1)
    const incoming = new Uint32Array(count)
    const queue = new Uint32Array(count)
    parent[0] = 0
    const groups = new Map()
    const solidShape = { ownerLike: 0, computationLike: 0, signalLike: 0 }
    let end = 1
    for (let cursor = 0; cursor < end; cursor++) {
      const i = queue[cursor]
      let owned = false, sources = false, observers = false, observerSlots = false
      for (let e = offsets[i]; e < offsets[i + 1]; e += ef.length) {
        const edgeType = edgeTypes[edges[e + kind]]
        if (edgeType === 'weak') continue
        const child = edges[e + target] / nf.length
        if (parent[child] === -1) {
          parent[child] = i
          incoming[child] = e
          queue[end++] = child
        }
        if (edgeType === 'property') {
          const property = strings[edges[e + label]]
          owned ||= property === 'owned'
          sources ||= property === 'sources'
          observers ||= property === 'observers'
          observerSlots ||= property === 'observerSlots'
        }
      }
      solidShape.ownerLike += Number(owned)
      solidShape.computationLike += Number(owned && sources)
      solidShape.signalLike += Number(observers && observerSlots)
      const entry = node(i)
      const prior = previous.get(entry.id)
      const growth = entry.selfBytes - (prior ?? 0)
      if (previous.has(entry.id) && !growth) continue
      const key = JSON.stringify([entry.type, entry.type.includes('string') ? '(string values omitted)' : entry.name])
      let group = groups.get(key)
      if (!group) groups.set(key, group = { type: entry.type, name: JSON.parse(key)[1], newNodes: 0, resizedNodes: 0,
        observedGrowthBytes: 0, largestGrowth: 0, representative: i })
      group.newNodes += Number(prior === undefined)
      group.resizedNodes += Number(prior !== undefined)
      group.observedGrowthBytes += growth
      if (growth > group.largestGrowth) {
        group.representative = i
        group.largestGrowth = growth
      }
    }

    function path(i) {
      const result = []
      while (i !== 0 && result.length < 24) {
        const e = incoming[i]
        const edgeType = edgeTypes[edges[e + kind]]
        const index = edges[e + label]
        const entry = node(i)
        if (entry.type.includes('string')) entry.name = '(string value omitted)'
        result.push({ ...entry, via: { type: edgeType, name: ['element', 'hidden'].includes(edgeType) ? index : strings[index]?.slice(0, 120) } })
        i = parent[i]
      }
      if (i === 0) result.push(node(0))
      return { reachesRoot: i === 0, nodes: result.reverse() }
    }

    return {
      reachableNodes: end,
      solidShape,
      topGrowth: [...groups.values()].sort((a, b) => b.observedGrowthBytes - a.observedGrowthBytes).slice(0, 20)
        .map(({ representative, ...group }) => ({ ...group, shortestNonWeakPath: path(representative) })),
    }
  }
  return { sizes, compare }
}
