// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs'
const { runs } = JSON.parse(readFileSync(process.argv[2]))
const fixture = (row) => row.id.slice(0, row.id.lastIndexOf('-'))
for (const count of new Set(runs.map(fixture))) {
  const rows = runs.filter(
    (r) => r.phase === 'measured' && fixture(r) === count,
  )
  const summary = {}
  for (const key of [...Object.keys(rows[0].spans), 'total', 'other']) {
    const times = rows
      .map(
        (r) =>
          r.spans[key] ??
          r[key] ??
          r.total - Object.values(r.spans).reduce((a, b) => a + b, 0),
      )
      .sort((a, b) => a - b)
    const mid = times.length / 2
    summary[key] = [
      times[0],
      (times[Math.ceil(mid) - 1] + times[Math.floor(mid)]) / 2,
      times[Math.ceil(0.95 * times.length) - 1],
      times.at(-1),
      times.reduce((a, b) => a + b, 0),
    ].map((v) => +v.toFixed(2))
  }
  console.log(count, 'min median p95 max sum (ms)', summary)
}
