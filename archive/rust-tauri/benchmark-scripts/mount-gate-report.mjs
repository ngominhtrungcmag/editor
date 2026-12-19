// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const stats = (values) => {
  assert(values.length && values.every((value) => Number.isFinite(value) && value >= 0))
  const sorted = values.toSorted((a, b) => a - b)
  const mid = sorted.length / 2
  return {
    min: sorted[0],
    median: (sorted[Math.ceil(mid) - 1] + sorted[Math.floor(mid)]) / 2,
    p95: sorted[Math.ceil(0.95 * sorted.length) - 1],
    max: sorted.at(-1),
  }
}
assert.deepEqual(
  stats(Array.from({ length: 20 }, (_, i) => 20 - i)),
  { min: 1, median: 10.5, p95: 19, max: 20 },
)

const read = (dir, name) => JSON.parse(readFileSync(join(dir, name + '.json')))
const docs = 'docs/rust-migration'
const [dir = docs, ...scaling] = process.argv.slice(2)
assert(scaling.every((size) => ['2000', '5000'].includes(size)))
const m0 = read(docs, 'replay')
const reference = read(docs, 'm15-baseline')
const parity = read(docs, 'm15-lifecycle')
const gate = read(dir, 'm15-gate')
const reload = read(dir, 'm15-gate-reload')
const identify = ({ id, phase, hash }) => ({ id, phase, hash })
assert.equal(m0.runs.length, 35)
assert.deepEqual(read(dir, 'm15-gate-default').runs.map(identify), m0.runs.map(identify))
for (const key of ['baselineSha', 'candidateHead', 'baselineBlob', 'candidateBlob']) {
  assert.equal(gate.provenance[key], parity.provenance[key], key)
}
const checkCandidate = (data) => {
  assert.equal(data.provenance.packageLockSha256, gate.provenance.packageLockSha256)
  assert.equal(data.provenance.bundles['renderer.js'], gate.provenance.bundles['renderer.js'])
  assert.equal(data.provenance.bundles['main.cjs'], gate.provenance.bundles['main.cjs'])
}
checkCandidate(reload)
assert.deepEqual(reload.reloads.map(identify), reference.reloads.map(identify))
assert.deepEqual(reload.fixtures, reference.fixtures)

const fixtureName = ({ count, layout }) => layout ? layout + '-' + count : String(count)
const forFixture = (rows, name) => rows.filter(({ id }) => id.startsWith(name + '-'))
const phase = (i) => i === 0 ? 'first' : i < 4 ? 'warmup' : 'measured'
const mount = (row) => row.spans.reconcile
const cycle = (row) => row.total
const rss = (rows) => {
  const processes = new Map()
  for (const row of rows) {
    assert(row.rssKiB.some(([type, , pid]) => type === 'Tab' && pid === row.rendererPid))
    for (const [type, kib, pid] of row.rssKiB) {
      if (type === 'Tab' && pid !== row.rendererPid) continue
      const key = type + ' ' + pid
      if (!processes.has(key)) processes.set(key, [])
      processes.get(key).push(kib)
    }
  }
  return Object.fromEntries([...processes].map(([key, values]) => [
    key, { samples: values.length, ...stats(values) },
  ]))
}
const summary = (rows, metrics) => {
  assert.equal(rows[0].phase, 'first')
  const measured = rows.filter((row) => row.phase === 'measured')
  return {
    samples: measured.length,
    ...Object.fromEntries(Object.entries(metrics).map(([name, value]) => [
      name, { first: value(rows[0]), ...stats(measured.map(value)) },
    ])),
    ...(rows[0].rendererPid && { rssKiB: rss(measured) }),
  }
}
const metrics = { mount, cycle }
assert.equal(gate.runs.length, 6 * 24 * 2)
const cycles = Object.fromEntries(reference.fixtures.map((fixture) => {
  const name = fixtureName(fixture)
  const rows = forFixture(gate.runs, name)
  assert.equal(rows.length, 48)
  const hash = reference.runs.find(({ id }) => id === name + '-0').hash
  for (const [index, row] of rows.entries()) {
    const pair = Math.floor(index / 2)
    const arm = (pair + index) % 2 === 0 ? 'baseline' : 'candidate'
    assert.deepEqual([row.id, row.phase, row.arm, row.hash, row.rendererPid],
      [name + '-' + pair, phase(pair), arm, hash, gate.rendererPids[arm]])
  }
  const baseline = summary(rows.filter(({ arm }) => arm === 'baseline'), metrics)
  const candidate = summary(rows.filter(({ arm }) => arm === 'candidate'), metrics)
  const ratios = Object.fromEntries(Object.keys(metrics).map((key) => [key, {
    median: candidate[key].median / baseline[key].median,
    p95: candidate[key].p95 / baseline[key].p95,
  }]))
  return [name, { baseline, candidate, ratios }]
}))
const reloadMetrics = {
  compile: (row) => row.compileMs,
  dispose: (row) => row.timing['reload.dispose'],
  mount: (row) => row.timing['reload.mount'],
  reload: (row) => row.timing['reload.total'],
  wall: (row) => row.wallMs,
}
const reloads = Object.fromEntries(reference.fixtures.map((fixture) => {
  const name = fixtureName(fixture)
  return [name, {
    baseline: summary(forFixture(reference.reloads, name), reloadMetrics),
    candidate: summary(forFixture(reload.reloads, name), reloadMetrics),
  }]
}))
const probes = Object.fromEntries(scaling.map((size) => {
  const data = read(dir, 'm15-gate-' + size)
  checkCandidate(data)
  assert.equal(data.fixtures[0].count, Number(size))
  assert.equal(data.runs.length, 7)
  assert.deepEqual(data.runs.map(identify), Array.from({ length: 7 }, (_, i) => ({
    id: size + '-' + i, phase: phase(i), hash: data.runs[0].hash,
  })))
  return [size, summary(data.runs, metrics)]
}))
const target = cycles['1000'].ratios
const targetPass = target.mount.median <= 0.8 && target.cycle.median <= 0.9 &&
  target.mount.p95 <= 1.05 && target.cycle.p95 <= 1.05
console.log(JSON.stringify({ targetPass, cycles, reloads, probes }, null, 2))
if (!targetPass) process.exitCode = 1
