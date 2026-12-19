/* SPDX-License-Identifier: MPL-2.0 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'

const root = new URL('../../', import.meta.url).pathname
const output = new URL('../../packages/rust-bridge/generated/', import.meta.url).pathname
const temp = new URL('../../rust/target/render-bindgen/', import.meta.url).pathname
const env = { ...process.env, PATH: [`${homedir()}/.cargo/bin`, process.env.PATH].join(':') }
const run = (file, args) => execFileSync(file, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] })

if (run('wasm-bindgen', ['--version']).toString().trim() !== 'wasm-bindgen 0.2.117') {
	throw new Error('unsupported wasm-bindgen version')
}
rmSync(temp, { recursive: true, force: true })
mkdirSync(output, { recursive: true })
run('rustup', ['run', '1.99.0', 'cargo', 'build', '--manifest-path', 'rust/Cargo.toml', '--release', '--locked', '--target', 'wasm32-unknown-unknown', '-p', 'orbital-render'])
run('wasm-bindgen', ['--target', 'web', '--omit-default-module-path', '--out-dir', temp,
	'rust/target/wasm32-unknown-unknown/release/orbital_render.wasm'])

const bytes = readFileSync(temp + 'orbital_render_bg.wasm')
const hash = createHash('sha256').update(bytes).digest('hex')
for (const [source, target] of [
	['orbital_render.js', 'renderer.js'],
	['orbital_render.d.ts', 'renderer.d.ts'],
	['orbital_render_bg.wasm', 'renderer_bg.wasm'],
	['orbital_render_bg.wasm.d.ts', 'renderer_bg.wasm.d.ts'],
]) writeFileSync(output + target, readFileSync(temp + source))
writeFileSync(output + 'renderer-loader.js', `
import init from './renderer.js'
export * from './renderer.js'
export const build = '${hash}'
export default () => init({ module_or_path: Uint8Array.from(atob('${bytes.toString('base64')}'), c => c.charCodeAt(0)) })
`)
console.error(`renderer wasm ${bytes.length} bytes ${hash}`)
