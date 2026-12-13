// SPDX-License-Identifier: MPL-2.0
import { createMathBackend, type Bindings } from './index'

export async function checkMath() {
  const math = createMathBackend()
  await math.init(true, async () => {
    const [load] = Object.values(
      import.meta.glob<
        Bindings & { default: () => Promise<void>; build: string }
      >('./generated/loader.js'),
    )
    const api = await load()
    await api.default()
    return { api, build: api.build }
  })
  const output = new Float64Array(6)
  math.compose2DBatch(new Float64Array([2, 3, 0, 1, 1, 0, 0, 0, 0]), output)
  const bounds = new Float64Array(4)
  math.transformedAabbBatch(new Float64Array([...output, 10, 20]), bounds)
  return { ...math.diagnostics(), verified: bounds.join(',') === '2,3,12,23' }
}
