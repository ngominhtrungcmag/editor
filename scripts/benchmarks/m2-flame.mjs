// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [file, fixture] = process.argv.slice(2)
assert(file && /^[-a-z0-9]+$/.test(fixture ?? ''), 'usage: m2-flame.mjs PROFILE_JSON FIXTURE_ID')
const result = JSON.parse(readFileSync(file, 'utf8'))
const profile = result.profiles?.[fixture]
assert(result.mode === 'profile' && result.status === 'PASS' && profile?.cpu?.samples?.length)
const dir = mkdtempSync(join(tmpdir(), 'm2-flame-'))
try {
  const input = join(dir, 'profile.json')
  writeFileSync(input, JSON.stringify({ cpu: profile.cpu, locations: profile.locations }))
  const flame = fileURLToPath(new URL('./flame.mjs', import.meta.url))
  const svg = execFileSync(process.execPath, [flame, input], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  process.stdout.write(svg.replaceAll('Flat 1,000 rect', fixture).replaceAll(' mount', ' workflow'))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
