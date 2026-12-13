// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import test from 'node:test'
import { transform } from 'esbuild'
import { audioTarget, scenarios, seed, sizes, sourceFor, target } from '../../scripts/benchmarks/m2-fixture.mjs'

test('M2 release matrix retains the planned workload', () => {
  assert.equal(seed, 1729)
  const interactive = scenarios.filter(({ id }) => /^mixed-\d+$/.test(id))
  assert.deepEqual(interactive.map(({ count }) => count), [16, 128, 256, 512, 1000, 2000, 5000, 10000])
  assert.deepEqual(interactive.map(({ count }) => count), sizes)
  assert.deepEqual(scenarios.find(({ id }) => id === target), { id: target, count: 1000, fps: 60, width: 1920, height: 1080 })
  assert.deepEqual(scenarios.find(({ id }) => id === audioTarget), { id: audioTarget, seconds: 300, rate: 48000, channels: 2 })
  assert.deepEqual(scenarios.filter(({ id }) => /^pcm-\d+m$/.test(id)).map(({ seconds }) => seconds), [60, 300, 900, 1800])
  for (const id of ['mixed-30fps', 'mixed-4k', 'static-1000', 'pcm-mono-edges', 'pcm-no-audio']) {
    assert(scenarios.some((spec) => spec.id === id), id)
  }
})

test('M2 fixture generates stable TSX with two scenes, nested Solid rows and 32 editable clips', async () => {
  const spec = scenarios.find(({ id }) => id === target)
  const source = sourceFor(spec)
  assert.equal(source, sourceFor(spec))
  assert.equal([...source.matchAll(/<rect id="track-\d+"/g)].length, 32)
  assert.equal([...source.matchAll(/<scene id=/g)].length, 2)
  assert.equal([...source.matchAll(/<For each=/g)].length, 4)
  assert.notEqual(source, sourceFor({ ...spec, static: true }))
  await transform(source, { loader: 'tsx' })
})
