// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { compileProject, resolveProject } from 'r4-projects'

async function run() {
  const fixture = join(__dirname, 'fixture')
  const project = await resolveProject(fixture)
  assert(project, 'No recognized staged entry')
  const compiled = await compileProject(fixture)
  assert(compiled.ok, compiled.ok ? undefined : compiled.error)
  await writeFile(join(__dirname, 'compiled.json'), JSON.stringify({ code: compiled.code, projectId: project.id }))
}

run().catch((error) => {
  if (process.env.R4_DIAGNOSTICS === '1') console.error(error)
  process.exitCode = 1
})
