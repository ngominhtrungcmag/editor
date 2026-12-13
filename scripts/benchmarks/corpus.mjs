// SPDX-License-Identifier: MPL-2.0
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const sha = (data) => createHash('sha256').update(data).digest('hex')
function fixture(count, nested = false) {
  const seed = 1729
  let state = seed
  const next = (n) => (state = (state * 16807) % 2147483647) % n
  const asset =
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="red"/></svg>'
  const rects = Array.from({ length: count }, (_, i) => [
    'r' + i, next(1800), next(960), next(360),
    '#' + next(16777216).toString(16).padStart(6, '0'),
  ])
  const body = nested
    ? `<group id="outer" expanded><For each={groups}>{(group) =>
<group id={group[0][0] + "-group"} expanded><For each={group}>{(r) =>
<rect id={r[0]} x={r[1]} y={r[2]} rotation={r[3]} width={40 + 20} height={60} fill={r[4]} end={10} />
}</For></group>
}</For></group>`
    : rects.map(([id, x, y, rotation, fill]) => `<rect id="${id}" x={${x}} y={${y}} rotation={${rotation}} width={40 + 20} height={60} fill="${fill}" end={10} />`).join('\n')
  const source = `// preserve this comment
${nested ? `import { For } from 'solid-js'
const groups = ${JSON.stringify(Array.from({ length: count / 32 }, (_, i) => rects.slice(i * 32, (i + 1) * 32)))}
` : ''}export default () => <stage id="stage"><scene id="scene" name="M0" width={1920} height={1080} fill="black" active>
<text id="title" x={10} width={500} height={100} end={10} color="white">Tiếng Việt</text>
${body}
</scene></stage>`
  return {
    source,
    asset,
    manifest: {
      count,
      ...(nested && { layout: 'nested' }),
      seed,
      fps: 30,
      seconds: 10,
      resolution: [1920, 1080],
      license: 'MPL-2.0',
      generator: 'scripts/benchmarks/corpus.mjs',
      capability: nested ? 'TSX Solid For + SVG decode + PNG' : 'TSX + SVG decode + PNG',
      sha256: { 'index.tsx': sha(source), 'dot.svg': sha(asset) },
    },
  }
}

export const fixtures = [16, 128, 1000].map((count) => fixture(count))
export const expandedFixtures = [fixtures[0], fixtures[1], fixture(256), fixture(512), fixtures[2], fixture(512, true)]
export const scalingFixture = (count) => fixture(count)
if (import.meta.main)
  writeFileSync(
    new URL('manifest.json', import.meta.url),
    JSON.stringify(
      fixtures.map((f) => f.manifest),
      null,
      2,
    ) + '\n',
  )
