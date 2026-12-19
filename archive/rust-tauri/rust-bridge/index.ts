// SPDX-License-Identifier: MPL-2.0
import { compose2D } from '../runtime/src/math/matrix2d'
import { aabbFromTransformedRect } from '../runtime/src/math/aabb'

type Batch = (input: Float64Array) => Float64Array
export type Bindings = {
  abi_version(): number
  compose_batch: Batch
  bounds_batch: Batch
}
type State = 'disabled' | 'initializing' | 'active' | 'fallback' | 'unsupported'

export function createMathBackend() {
  let api: Bindings | undefined
  let state: State = 'disabled'
  let reason = 'off'
  let build = 'none'
  let fallbacks = 0
  function fail(code: string) {
    api = undefined
    state = 'fallback'
    reason = code
    fallbacks++
  }
  function run(input: Float64Array, output: Float64Array, compose: boolean) {
    const stride = compose ? 9 : 8
    const width = compose ? 6 : 4
    if (
      !(input instanceof Float64Array) ||
      !(output instanceof Float64Array) ||
      input.buffer === output.buffer ||
      input.length % stride ||
      output.length !== (input.length / stride) * width
    )
      throw new RangeError('math ABI 1 layout')
    if (api) {
      try {
        const result = compose
          ? api.compose_batch(input)
          : api.bounds_batch(input)
        if (result instanceof Float64Array && result.length === output.length) {
          output.set(result)
          return
        }
        fail('shape')
      } catch {
        fail('trap')
      }
    }
    for (let i = 0, j = 0; i < input.length; i += stride, j += width) {
      const a = input[i],
        b = input[i + 1],
        c = input[i + 2],
        d = input[i + 3],
        e = input[i + 4],
        f = input[i + 5],
        g = input[i + 6],
        h = input[i + 7],
        k = input[i + 8]
      if (compose) {
        const m = compose2D(a, b, c, d, e, f, g, h, k)
        output[j] = m.a
        output[j + 1] = m.b
        output[j + 2] = m.c
        output[j + 3] = m.d
        output[j + 4] = m.e
        output[j + 5] = m.f
      } else {
        const m = aabbFromTransformedRect({ a, b, c, d, e, f }, g, h)
        output[j] = m.minX
        output[j + 1] = m.minY
        output[j + 2] = m.maxX
        output[j + 3] = m.maxY
      }
    }
  }
  return {
    diagnostics: () => ({
      state,
      backend: api ? 'rust-wasm' : 'typescript',
      reason,
      build,
      fallbacks,
    }),
    compose2DBatch: (input: Float64Array, output: Float64Array) =>
      run(input, output, true),
    transformedAabbBatch: (input: Float64Array, output: Float64Array) =>
      run(input, output, false),
    async init(
      enabled: boolean,
      load: () => Promise<{ api: Bindings; build: string }>,
    ) {
      if (!enabled || state !== 'disabled') return
      if (typeof WebAssembly === 'undefined') {
        state = 'unsupported'
        reason = 'unsupported'
        return
      }
      state = 'initializing'
      reason = 'loading'
      try {
        const module = await load()
        build = module.build
        if (module.api.abi_version() !== 1) return fail('abi')
        api = module.api
        state = 'active'
        reason = 'ready'
      } catch {
        fail('load')
      }
    },
  }
}
