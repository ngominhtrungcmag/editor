// SPDX-License-Identifier: MPL-2.0
import { readFile } from 'node:fs/promises'

// Koota 0.6.6 specializes these four SoA accessors with new Function.
// Use equivalent closures exclusively in the CSP-constrained pilot bundle.
export const staticKootaAccessors = {
  name: 'm4-static-koota-accessors',
  setup(build) {
    let patched = false
    build.onLoad({ filter: /[\\/]koota[\\/]dist[\\/]chunk-[^/\\]+\.js$/ }, async ({ path }) => {
      const contents = await readFile(path, 'utf8')
      const start = contents.indexOf('function createSoASetFunction(schema) {')
      if (start < 0) return
      const end = contents.indexOf('function createAoSSetFunction(', start)
      const codegen = contents.slice(start, end).match(/new Function\(/g)
      if (patched || end < 0 || codegen?.length !== 4) throw new Error('Unexpected Koota accessor implementation')
      patched = true
      return { contents: contents.slice(0, start) + `
function createSoASetFunction(schema) {
  const keys = Object.keys(schema);
  return (index, store, value) => {
    for (const key of keys) if (key in value) store[key][index] = value[key];
  };
}
function createSoAFastSetFunction(schema) {
  const keys = Object.keys(schema);
  return (index, store, value) => {
    for (const key of keys) store[key][index] = value[key];
  };
}
function createSoAFastSetChangeFunction(schema) {
  const keys = Object.keys(schema);
  return (index, store, value) => {
    let changed = false;
    for (const key of keys) {
      if (store[key][index] !== value[key]) {
        store[key][index] = value[key];
        changed = true;
      }
    }
    return changed;
  };
}
function createSoAGetFunction(schema) {
  const keys = Object.keys(schema);
  return (index, store) => Object.fromEntries(keys.map((key) => [key, store[key][index]]));
}
` + contents.slice(end) }
    })
    build.onEnd(({ errors }) => {
      if (!patched && errors.length === 0) return { errors: [{ text: 'Expected pinned Koota accessors in pilot bundle' }] }
    })
  },
}
