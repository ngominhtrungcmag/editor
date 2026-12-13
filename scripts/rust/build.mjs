// SPDX-License-Identifier: MPL-2.0
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const parity = process.argv.includes('--parity')
const dir = parity ? 'rust/target/parity' : 'packages/rust-bridge/generated'
const run = (file, args) =>
  execFileSync(file, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
assert.equal(run('wasm-bindgen', ['--version']).trim(), 'wasm-bindgen 0.2.117')
rmSync(dir, { recursive: true, force: true })
run('rustup', [
  'run',
  '1.99.0',
  'cargo',
  'build',
  '--manifest-path',
  'rust/Cargo.toml',
  '--release',
  '--locked',
  '--target',
  'wasm32-unknown-unknown',
  '-p',
  'orbital-wasm',
  ...(parity ? ['--features', 'parity'] : []),
])
run('wasm-bindgen', [
  '--target',
  'web',
  '--omit-default-module-path',
  '--out-dir',
  dir,
  'rust/target/wasm32-unknown-unknown/release/orbital_wasm.wasm',
])
const bytes = readFileSync(dir + '/orbital_wasm_bg.wasm')
assert(WebAssembly.validate(bytes))
console.error(dir, bytes.length, createHash('sha256').update(bytes).digest('hex'))
if (!parity)
  writeFileSync(
    dir + '/loader.js',
    `
import init from './orbital_wasm.js'
export * from './orbital_wasm.js'
export const build='${createHash('sha256').update(bytes).digest('hex')}'
export default () => init({module_or_path:Uint8Array.from(atob('${bytes.toString('base64')}'), c=>c.charCodeAt(0))})
`,
  )
