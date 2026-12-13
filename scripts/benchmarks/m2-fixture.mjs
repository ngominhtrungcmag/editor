// SPDX-License-Identifier: MPL-2.0
export const seed = 1729
export const sizes = [16, 128, 256, 512, 1000, 2000, 5000, 10000]
export const target = 'mixed-1000'
export const audioTarget = 'pcm-5m'
export const scenarios = [
  ...sizes.map((count) => ({ id: 'mixed-' + count, count, fps: 60, width: 1920, height: 1080 })),
  { id: 'mixed-30fps', count: 1000, fps: 30, width: 1920, height: 1080 },
  { id: 'mixed-4k', count: 1000, fps: 60, width: 3840, height: 2160 },
  { id: 'static-1000', count: 1000, fps: 60, width: 1920, height: 1080, static: true },
  ...[1, 5, 15, 30].map((minutes) => ({ id: 'pcm-' + minutes + 'm', seconds: minutes * 60, rate: 48000, channels: 2 })),
  { id: 'pcm-mono-edges', seconds: 4, rate: 22050, channels: 1 },
  { id: 'pcm-no-audio', seconds: 0, rate: 48000, channels: 2 },
]
export const smoke = [
  { ...scenarios[0], id: 'smoke-mixed', count: 128, width: 640, height: 360 },
  { ...scenarios.at(-2), id: 'smoke-pcm' },
  scenarios.at(-1),
]

export function sourceFor({ count, width, height, fps, static: fixed }) {
  let state = seed
  const next = (max) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state % max
  }
  const tracks = Math.min(32, count)
  const extra = Array.from({ length: count - tracks }, (_, i) => [
    i, next(width - 64) + 20, next(height - 64) + 20, 10 + next(45), 10 + next(32), '#'+next(0x1000000).toString(16).padStart(6, '0'),
  ])
  const groups = (rows) => JSON.stringify(Array.from({ length: Math.ceil(rows.length / 20) },
    (_, i) => rows.slice(i * 20, i * 20 + 20)))
  const middle = Math.ceil(extra.length * 0.85)
  const trackGroups = Array.from({ length: Math.ceil(tracks / 8) }, (_, group) => {
    const children = Array.from({ length: Math.min(8, tracks - group * 8) }, (_, index) => {
      const i = group * 8 + index
      return `<rect id="track-${i}" name="track-${i}" x={${i * 13 + 40}} y={${i * 5 + 32}} width={38} height={19} start={${30 + i % 4 * 3}/${fps}} end={${122 + i % 7 * 2}/${fps}} fill="#df4678" />`
    })
    return `<group id="track-group-${group}" expanded x={${group * 18}} y={${group * 10}} rotation={${group * 2}}>${children.join('\n')}</group>`
  })
  const nested = (name) => `<group id="${name}-groups" expanded x={18} y={12} rotation={-3}>
    <For each={${name}}>{(row) => <group id="${name}-group" expanded={row[0][0] % 3 !== 0} scale={0.9}>
      <For each={row}>{(cell) => <Cell cell={cell} />}</For>
    </group>}</For>
  </group>`
  return `import { For } from 'solid-js'
// Preserve this comment and the hero width expression during source edits.
/** @inspect boolean */
const shift = false
const main = ${groups(extra.slice(0, middle))}
const second = ${groups(extra.slice(middle))}
const Cell = ({ cell }) => cell[0] % 3 === 0
  ? <ellipse id="ellipse" name={'cell-' + cell[0]} x={cell[1]${fixed ? '' : ' + (shift ? 4 : 0)'}} y={cell[2]} width={cell[3]} height={cell[4]} fill={cell[5]} end={6} />
  : <rect id="rect" name={'cell-' + cell[0]} x={cell[1]${fixed ? '' : ' + (shift ? 6 : 0)'}} y={cell[2]} width={cell[3]} height={cell[4]} fill={cell[5]} start={cell[0] % 12 / 60} end={6}>
      ${fixed ? '' : `{cell[0] % 4 === 1 && <keyframeTrack id="position" property="x">
        <keyframe id="first" time={0} value={cell[1]} easing="linear" />
        <keyframe id="middle" time={12.5 / ${fps}} value={cell[1] + 14} easing="inOutQuad" />
        <keyframe id="last" time={24 / ${fps}} value={cell[1] + 31} />
      </keyframeTrack>}`}
    </rect>
export default () => <stage id="stage">
  <scene id="main" name="main" width={${width}} height={${height}} fill="#161321" active>
    <rect id="hero" name="hero" x={25} y={24} width={20 + 12} height={24} fill="white" end={6} expanded>
      <clipPath id="hero-clip"><rect id="cut" x={4} width={22} height={24} /></clipPath>
      <animation id="zero" type="fade" duration={0} />
      <keyframeTrack id="hero-motion" property="y">
        <keyframe id="hero-a" time={0} value={24} easing="linear" />
        <keyframe id="hero-b" time={12.5 / ${fps}} value={64} easing="inOutQuad" />
        <keyframe id="hero-c" time={24 / ${fps}} value={100} />
      </keyframeTrack>
    </rect>
    <sequence id="sequence" name="sequence">
      <rect id="lead" name="lead" x={105} y={26} width={20} height={20} fill="orange" start={0} end={0.75} />
      <rect id="tail" name="tail" x={130} y={26} width={20} height={20} fill="cyan" start={0.75} end={2} />
    </sequence>
    ${nested('main')}
    ${trackGroups.join('\n')}
  </scene>
  <scene id="second" name="second" x={${width + 100}} width={${width}} height={${height}} fill="#142739">
    <ellipse id="marker" x={12} y={12} width={28} height={28} fill="yellow" end={6} />
    ${nested('second')}
  </scene>
</stage>
`
}
