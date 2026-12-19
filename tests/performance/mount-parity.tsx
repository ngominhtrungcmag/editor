// SPDX-License-Identifier: MPL-2.0
import { For } from 'solid-js'

// This comment must survive the editor's write.
const cells = [
  { name: 'a', y: 21, colors: ['red', 'blue', 'green'] },
  { name: 'b', y: 66, colors: ['red', 'blue', 'green'] },
  { name: 'c', y: 103, colors: ['red', 'blue', 'green'] },
]

/** @inspect boolean */
const rearranged = false

const Project = () => {
  return <stage id="stage">
    <scene id="main" name="main" width={192} height={144} fill="black" active>
      <rect id="hero" name="hero" x={25} y={24} width={20 + 12} height={24} fill="white" end={2} />
      <group id="outer" name="outer" expanded>
        <For each={rearranged ? [cells[1], cells[2], cells[0]] : [cells[0], cells[1]]}>
          {(row) => <group id="row" name={row.name} expanded>
            <For each={rearranged ? [row.colors[1], row.colors[2], row.colors[0]] : row.colors.slice(0, 2)}>
              {(color) => <rect id="cell" name={color} x={95 + row.colors.indexOf(color) * 20}
                y={row.y} width={12} height={16} fill={color} end={color === 'blue' ? 0.6 : 0.3} />}
            </For>
          </group>}
        </For>
      </group>
    </scene>
    <scene id="second" name="second" width={192} height={144} fill="black">
      <rect id="marker" name="marker" x={35} y={60} width={18} height={18} fill="yellow" end={2} />
      <rect id="early" name="early" x={80} y={60} width={18} height={18} fill="red" end={0.3} />
      <rect id="middle" name="middle" x={120} y={60} width={18} height={18} fill="blue" start={0.3} end={0.6} />
    </scene>
  </stage>
}

export default Project
