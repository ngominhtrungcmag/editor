// SPDX-License-Identifier: MPL-2.0
import { buildSync } from 'esbuild'
import { writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const source = buildSync({
  stdin: {
    contents: ['common', 'matrix2d', 'aabb']
      .map(
        (name) => "export * from './packages/runtime/src/math/" + name + ".ts'",
      )
      .join(';'),
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
}).outputFiles[0].text
export const ts = await import(
  'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
)
let seed = 1729
const rand = () => (((seed = (seed * 16807) % 2147483647) % 2001) - 1000) / 10
const rows = [
  [0, 0, 0, 1, 1, 0, 0, 0, 0],
  [-0, -0, -0, -0, 0, 0, 0, -0, 0],
  [1, 0, 0, 1, 1, 0, 0, 0, 0],
  [0, 0, 0, 0, 2, 1, 1, 0, 0],
  [1, 2, 0, 2, 0, 1, 2, 0, 0],
  [1, 2, 7201, -2, 3, 4, 5, 3601, -722],
  [0, 0, 0, 1e-14, 1, 0, 0, 0, 0],
  ...[NaN, Infinity, -Infinity, Number.MAX_VALUE].map((x) => [
    x,
    1,
    0,
    1,
    1,
    0,
    0,
    0,
    0,
  ]),
  ...Array.from({ length: 1000 }, () => Array.from({ length: 9 }, rand)),
]
const values = Object.values
export const fixtures = rows.map((input) => {
  const [x, y, r, sx, sy, px, py, kx, ky] = input
  const m = ts.compose2D(...input),
    n = ts.translate2D(px, py)
  const q = ts.rectToQuad(m, 8, 5),
    p = ts.rectToQuad(n, 1, 1)
  const box = ts.aabbFromTransformedRect(m, 8, 5)
  const expected = [
    ts.degToRad(x),
    ts.radToDeg(x),
    ts.clamp(x, y, r),
    ...values(ts.identity2D()),
    ...values(m),
    ...values(n),
    ...values(ts.rotate2D(r)),
    ...values(ts.scale2D(sx, sy)),
    ...values(ts.skew2D(kx, ky)),
    ...values(ts.multiply2D(m, n)),
    ...values(ts.decompose2D(m)),
    ...values(ts.invert2D(m)),
    ...values(ts.transformPoint(m, x, y)),
    ...q.flatMap(values),
    ...values(box),
    ...values(ts.quadCenter(q)),
    +ts.aabbsIntersect(box, ts.aabbFromTransformedRect(n, 1, 1)),
    +ts.pointInQuad(px, py, q),
    +ts.quadsIntersect(q, p),
    +ts.quadContainsQuad(q, p),
  ]
  return { input, expected }
})
const tagged = JSON.stringify(fixtures, (_, v) =>
  typeof v !== 'number'
    ? v
    : Object.is(v, -0)
      ? '-0'
      : Number.isFinite(v)
        ? v
        : String(v),
)
if (import.meta.main) writeFileSync(process.argv[2], tagged)
else
  assert.equal(
    createHash('sha256').update(tagged).digest('hex'),
    '59e83ddab0a17dbb8116b9319aaca240db0d8f64f40cbf64773ce9b32a4a0d55',
    'TS oracle changed, review before updating',
  )
