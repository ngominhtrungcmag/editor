import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const stubs = new Map([
  ['m4-wasm', 'export default null'],
  ['m4-wasm-bytes', 'export default null'],
  ['./paint-fixtures.mjs', 'export const openPaintFixtures = null'],
  ['./paint-gpu.mjs', 'export const createPaintPilot = null, openPaintGpu = null'],
])
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (stubs.has(specifier)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(stubs.get(specifier)), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
const { golden } = await import('./paint-browser.mjs').finally(() => hooks.deregister())

const width = 128, height = 128
const set = (frame, x, y, rgba) => frame.set(rgba, (y * width + x) * 4)
const base = new Uint8Array(width * height * 4)
for (let y = 16; y < 48; y++) {
  for (let x = 16; x < 48; x++) set(base, x, y, [255, 255, 255, 255])
}
const compare = (canvas, gpu) => golden({ width, height }, [], canvas, gpu)

const isolated = base.slice()
set(isolated, 80, 80, [16, 0, 0, 64])
assert.equal((await compare(isolated, isolated)).pass, true, 'intact isolated pixel')
assert.equal((await compare(isolated, base)).pass, false, 'erased isolated pixel')

const stroke = base.slice()
for (let x = 76; x < 85; x++) set(stroke, x, 80, [0, 32, 0, 64])
const brokenStroke = stroke.slice()
set(brokenStroke, 80, 80, [0, 0, 0, 0])
assert.equal((await compare(stroke, stroke)).pass, true, 'intact thin stroke')
assert.equal((await compare(stroke, brokenStroke)).pass, false, 'gap in thin stroke')

const overlap = stroke.slice()
set(overlap, 80, 80, [0, 64, 0, 112])
assert.equal((await compare(overlap, overlap)).pass, true, 'intact alpha overlap')
assert.equal((await compare(overlap, stroke)).pass, false, 'missing alpha from overlapping stroke')

const antialiased = base.slice()
set(antialiased, 80, 80, [8, 0, 0, 32])
set(antialiased, 81, 80, [8, 0, 0, 32])
assert.equal((await compare(isolated, antialiased)).pass, true, 'AA distributes alpha to a neighbor')

const boundaryFringe = base.slice()
set(boundaryFringe, 15, 24, [32, 32, 32, 32])
assert.equal((await compare(boundaryFringe, base)).pass, true, 'AA fringe beside filled area')

console.log('paint regression PASS')
