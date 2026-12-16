// SPDX-License-Identifier: MPL-2.0
import { createMathBackend, type Bindings } from './index'
import type { PeakReducer, SilenceScanner } from '@diffusionstudio/runtime'

type Loader = Bindings & {
  default: () => Promise<unknown>
  build: string
  scan_silence?: SilenceScanner
  reduce_peak_bytes?: PeakReducer
  reduce_peaks?: PeakReducer
}

let bindings: Promise<Loader> | undefined

function loadBindings() {
  return bindings ??= (async () => {
    const [load] = Object.values(import.meta.glob<Loader>('./generated/loader.js'))
    if (!load) throw new Error('Missing Wasm loader')
    const api = await load()
    await api.default()
    return api
  })()
}

export async function loadWaveformKernels() {
  if (typeof WebAssembly === 'undefined') return
  const api = await loadBindings()
  if (api.abi_version() !== 1) return
  return {
    scanSilence: typeof api.scan_silence === 'function' ? api.scan_silence : undefined,
    reducePeaks: typeof api.reduce_peak_bytes === 'function' ? api.reduce_peak_bytes
      : typeof api.reduce_peaks === 'function' ? api.reduce_peaks : undefined,
  }
}

export async function checkMath() {
  const math = createMathBackend()
  await math.init(true, async () => {
    const api = await loadBindings()
    return { api, build: api.build }
  })
  const output = new Float64Array(6)
  math.compose2DBatch(new Float64Array([2, 3, 0, 1, 1, 0, 0, 0, 0]), output)
  const bounds = new Float64Array(4)
  math.transformedAabbBatch(new Float64Array([...output, 10, 20]), bounds)
  return { ...math.diagnostics(), verified: bounds.join(',') === '2,3,12,23' }
}
