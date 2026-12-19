// SPDX-License-Identifier: MPL-2.0
import { buildSync } from 'esbuild'
const js = buildSync({
  entryPoints: ['packages/rust-bridge/index.ts'],
  bundle: true,
  format: 'esm',
  write: false,
}).outputFiles[0].text
export const { createMathBackend } = await import(
  'data:text/javascript;base64,' + Buffer.from(js).toString('base64')
)
