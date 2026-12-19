// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const { cpu, locations = {} } = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const nodes = new Map(cpu.nodes.map((node) => [node.id, { ...node, own: 0 }]))
assert(cpu.samples.length && cpu.samples.length === cpu.timeDeltas.length)
for (const [i, id] of cpu.samples.entries()) nodes.get(id).own += cpu.timeDeltas[i]

function sum(id) {
  const node = nodes.get(id)
  node.total = (node.children ?? []).reduce((total, child) => total + sum(child), node.own)
  return node.total
}

const root = cpu.nodes[0].id
assert(sum(root) > 0)
const width = 1200
const scale = (width - 20) / nodes.get(root).total
const escape = (str) => String(str).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const frames = []
let height = 0

function draw(id, x, depth) {
  const { callFrame, own, total, children = [] } = nodes.get(id)
  const w = total * scale
  if (w < 0.5) return
  height = Math.max(height, depth + 1)
  const where = locations[id]
  const name = where?.name || callFrame.functionName || '(anonymous)'
  const source = where ? ` — ${where.source}:${where.line}` : ''
  const label = escape(`${name}${source} — ${(total / 1000).toFixed(1)} ms inclusive, ${(own / 1000).toFixed(1)} ms self`)
  const retained = Math.floor((w - 8) / 7)
  const text = retained > 2 ? `<text x="${x + 4}" y="14">${escape(name.slice(0, retained))}</text>` : ''
  const hue = [...name].reduce((n, c) => n + c.charCodeAt(0), 0) % 42
  frames.push({ depth, markup: `<g><title>${label}</title><rect x="${x}" width="${w}" height="17" fill="hsl(${hue} 82% 68%)"/>${text}</g>` })
  for (const child of children) {
    draw(child, x, depth + 1)
    x += nodes.get(child).total * scale
  }
}

draw(root, 10, 0)
const svgHeight = 50 + height * 18
console.log(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${svgHeight}" viewBox="0 0 ${width} ${svgHeight}" role="img">
<title>Flat 1,000 rect V8 mount CPU flame graph</title>
<desc>Width shows sampled CPU time. Parents appear below children. Hover a frame for its source and sampled time.</desc>
<style>text { font: 12px monospace } g:hover rect { stroke: #111 }</style>
<rect width="100%" height="100%" fill="white"/>
<text x="10" y="24">Flat 1,000 rect mount, ${cpu.samples.length} V8 samples</text>
${frames.map(({ depth, markup }) => `<g transform="translate(0 ${svgHeight - 12 - (depth + 1) * 18})">${markup}</g>`).join('\n')}
</svg>`)
