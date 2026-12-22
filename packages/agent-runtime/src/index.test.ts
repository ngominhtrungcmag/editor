import { describe, expect, it } from 'vitest'
import { AGENT_PHASES, createAgentHandoff, nextAgentPhase, validateAgentManifest, type AgentProjectManifest } from './index'

const manifest: AgentProjectManifest = {
  schemaVersion: 1,
  projectId: 'demo',
  entryFile: 'index.tsx',
  goal: 'Turn the brief into a short film.',
  currentPhase: 'scene-plan',
  scenes: [{ id: 's01', title: 'Opening', intent: 'Establish place.', acceptance: ['Readable subject'] }],
  assets: [{ id: 'logo', path: 'assets/logo.png', kind: 'image', source: 'project', required: true }],
  constraints: { localOnly: true, allowPaidGeneration: false, requireVisualReview: true, requireFinalRender: true },
}

describe('agent runtime contract', () => {
  it('keeps the production phases ordered', () => {
    expect(AGENT_PHASES).toEqual(['intake', 'story', 'scene-plan', 'source-edit', 'preflight', 'capture', 'review', 'render'])
    expect(nextAgentPhase('review', manifest.constraints)).toBe('render')
  })

  it('validates a usable manifest', () => {
    expect(validateAgentManifest(manifest)).toEqual([])
  })

  it('rejects policy and scene errors before work starts', () => {
    const invalid = { ...manifest, constraints: { ...manifest.constraints, allowPaidGeneration: true }, scenes: [{ ...manifest.scenes[0], acceptance: [], endFrame: 1, startFrame: 2 }] }
    expect(validateAgentManifest(invalid)).toEqual(expect.arrayContaining([
      'Scene "s01" has no acceptance criteria.',
      'Scene "s01" must have endFrame greater than startFrame.',
      'localOnly projects cannot allow paid generation.',
    ]))
  })

  it('creates a serializable handoff without mutating caller arrays', () => {
    const changedFiles = ['index.tsx']
    const handoff = createAgentHandoff({
      projectId: 'demo', status: 'ready', phase: 'capture', changedFiles, artifacts: [], blockers: [], decisions: [], constraints: manifest.constraints,
    })
    expect(handoff).toMatchObject({ schemaVersion: 1, nextPhase: 'review', phase: 'capture' })
    expect(handoff.changedFiles).not.toBe(changedFiles)
  })
})
