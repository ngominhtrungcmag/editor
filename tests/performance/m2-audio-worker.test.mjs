// SPDX-License-Identifier: MPL-2.0
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { build } from 'esbuild'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { digest } from '../../scripts/benchmarks/m2-values.js'
import { prepareAudio } from '../../scripts/benchmarks/m2-audio.js'
import { DEFAULT_SILENCE_OPTIONS as options } from '../../apps/web/src/engine/silence/detect.ts'

let silence
let waveform

beforeAll(async () => {
  const scope = () => ({
    onmessage: null,
    postMessage: vi.fn((value, transfer = []) => structuredClone(value, { transfer })),
  })
  silence = scope()
  waveform = scope()
  try {
    vi.stubGlobal('self', silence)
    await import('../../apps/web/src/engine/silence/worker.ts')
    vi.stubGlobal('self', waveform)
    await import('../../packages/assets/src/derive/waveform-worker.ts')
  } finally {
    vi.unstubAllGlobals()
  }
})

afterEach(() => vi.clearAllMocks())

async function request(scope, data) {
  await scope.onmessage({ data })
  return scope.postMessage.mock.results.at(-1).value
}

it.each([[22050, 1], [48000, 2], [48000, 4]])('decodes %i Hz, %i-channel PCM and seeks into its silent gap', async (rate, channels) => {
  const { file } = await prepareAudio({ seconds: 4, rate, channels })
  expect(await request(silence, { file, start: 2, end: 2.75, options })).toEqual({ silences: [[2, 2.75]] })
  const { peaks } = await request(waveform, { file, peaksPerSecond: 100 })
  expect(peaks).toBeInstanceOf(Uint8ClampedArray)
  expect(peaks).toHaveLength(400)
  expect(peaks.slice(200, 275).every((peak) => peak === 0)).toBe(true)
  expect(peaks.slice(25, 60).every((peak) => peak > 0)).toBe(true)
  expect(waveform.postMessage.mock.calls.at(-1)[1][0].byteLength).toBe(0)
})

it('reports video-only and corrupt media, then handles another request', async () => {
  const { file } = await prepareAudio({ seconds: 0, rate: 48000, channels: 2 })
  const corrupt = new Blob([Uint8Array.of(0, 1, 2, 3)])
  expect(await request(silence, { file, start: 0, end: 1, options })).toEqual({ silences: null })
  expect(await request(waveform, { file, peaksPerSecond: 100 })).toEqual({ peaks: null })
  expect(await request(silence, { file: corrupt, start: 0, end: 1, options })).toEqual({ error: expect.any(String) })
  expect(await request(waveform, { file: corrupt, peaksPerSecond: 100 })).toEqual({ error: expect.any(String) })
  expect(await request(silence, { file, start: 0, end: 1, options })).toEqual({ silences: null })
})

it('completes a long PCM request and releases the waveform buffer for transfer', async () => {
  const { file } = await prepareAudio({ seconds: 60, rate: 48000, channels: 2 })
  const { silences } = await request(silence, { file, start: 0, end: 60, options })
  expect(silences.length).toBe(15)
  expect(silences.every(([start, end]) => start >= 0 && end <= 60 && end > start)).toBe(true)
  const { peaks } = await request(waveform, { file, peaksPerSecond: 100 })
  expect(peaks).toHaveLength(6000)
  expect(await digest(peaks)).toBe('dac23987c1d49279888afa38bcb703aa5fa03f5b4bf1db8f98b1cdfbe6233e68')
  expect(waveform.postMessage.mock.calls.at(-1)[1][0].byteLength).toBe(0)
})

it('terminates an isolated silence worker after a PCM request starts', async () => {
  const { file } = await prepareAudio({ seconds: 300, rate: 48000, channels: 2 })
  const { outputFiles: [entry] } = await build({
    entryPoints: ['apps/web/src/engine/silence/worker.ts'],
    bundle: true, write: false, platform: 'node', format: 'cjs',
  })
  const worker = new Worker(`
    const { parentPort } = require('node:worker_threads')
    globalThis.self = { postMessage: (response) => parentPort.postMessage(response) }
    ${entry.text}
    parentPort.on('message', (data) => {
      const response = self.onmessage({ data })
      parentPort.postMessage('started')
      return response
    })
  `, { eval: true })
  try {
    const started = once(worker, 'message')
    worker.postMessage({ file, start: 0, end: 300, options })
    expect(await started).toEqual(['started'])
    expect(await worker.terminate()).toBe(1)
  } finally {
    await worker.terminate()
  }
})
