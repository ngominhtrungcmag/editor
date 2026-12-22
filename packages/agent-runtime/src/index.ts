/** Versioned contract shared by UI, CLI, MCP and agent adapters. */
export const AGENT_RUNTIME_VERSION = 1 as const

export const AGENT_PHASES = [
  'intake',
  'story',
  'scene-plan',
  'source-edit',
  'preflight',
  'capture',
  'review',
  'render',
] as const

export type AgentPhase = (typeof AGENT_PHASES)[number]
export type AgentStatus = 'ready' | 'blocked' | 'complete'

export interface AgentScene {
  id: string
  title: string
  screenplaySceneId?: string
  compositionId?: string
  startFrame?: number
  endFrame?: number
  intent: string
  acceptance: string[]
}

export interface AgentAsset {
  id: string
  path: string
  kind: 'video' | 'audio' | 'image' | 'font' | 'data' | 'generated'
  source: 'project' | 'local' | 'byok' | 'cloud'
  required: boolean
}

export interface AgentProjectManifest {
  schemaVersion: typeof AGENT_RUNTIME_VERSION
  projectId: string
  entryFile: string
  goal: string
  currentPhase: AgentPhase
  scenes: AgentScene[]
  assets: AgentAsset[]
  constraints: {
    localOnly: boolean
    allowPaidGeneration: boolean
    requireVisualReview: boolean
    requireFinalRender: boolean
  }
}

export interface AgentArtifact {
  kind: 'source' | 'plan' | 'capture' | 'review' | 'render' | 'manifest'
  path: string
  sha256?: string
  sceneId?: string
}

export interface AgentHandoff {
  schemaVersion: typeof AGENT_RUNTIME_VERSION
  projectId: string
  status: AgentStatus
  phase: AgentPhase
  nextPhase: AgentPhase | null
  changedFiles: string[]
  artifacts: AgentArtifact[]
  blockers: string[]
  decisions: string[]
}

export function validateAgentManifest(manifest: AgentProjectManifest): string[] {
  const errors: string[] = []
  if (manifest.schemaVersion !== AGENT_RUNTIME_VERSION) errors.push('Unsupported agent manifest schemaVersion.')
  if (!manifest.projectId.trim()) errors.push('projectId must not be empty.')
  if (!manifest.entryFile.trim()) errors.push('entryFile must not be empty.')
  if (!manifest.goal.trim()) errors.push('goal must not be empty.')
  if (manifest.scenes.length === 0) errors.push('At least one scene is required.')
  const sceneIds = new Set<string>()
  for (const scene of manifest.scenes) {
    if (sceneIds.has(scene.id)) errors.push(`Duplicate scene id "${scene.id}".`)
    sceneIds.add(scene.id)
    if (!scene.intent.trim()) errors.push(`Scene "${scene.id}" has no intent.`)
    if (scene.acceptance.length === 0) errors.push(`Scene "${scene.id}" has no acceptance criteria.`)
    if (scene.startFrame !== undefined && scene.endFrame !== undefined && scene.endFrame <= scene.startFrame) {
      errors.push(`Scene "${scene.id}" must have endFrame greater than startFrame.`)
    }
  }
  const assetIds = new Set<string>()
  for (const asset of manifest.assets) {
    if (assetIds.has(asset.id)) errors.push(`Duplicate asset id "${asset.id}".`)
    assetIds.add(asset.id)
    if (!asset.path.trim()) errors.push(`Asset "${asset.id}" has no path.`)
    if (manifest.constraints.localOnly && (asset.source === 'cloud' || asset.source === 'byok')) {
      errors.push(`Asset "${asset.id}" violates localOnly policy.`)
    }
  }
  if (manifest.constraints.localOnly && manifest.constraints.allowPaidGeneration) {
    errors.push('localOnly projects cannot allow paid generation.')
  }
  return errors
}

export function nextAgentPhase(phase: AgentPhase, options: AgentProjectManifest['constraints']): AgentPhase | null {
  const index = AGENT_PHASES.indexOf(phase)
  if (index < 0 || phase === 'render') return null
  if (phase === 'review' && !options.requireFinalRender) return null
  return AGENT_PHASES[index + 1] ?? null
}

export function createAgentHandoff(input: Omit<AgentHandoff, 'schemaVersion' | 'nextPhase'> & {
  constraints: AgentProjectManifest['constraints']
}): AgentHandoff {
  const { constraints, ...handoff } = input
  return {
    ...handoff,
    schemaVersion: AGENT_RUNTIME_VERSION,
    nextPhase: nextAgentPhase(input.phase, constraints),
    changedFiles: [...input.changedFiles],
    artifacts: [...input.artifacts],
    blockers: [...input.blockers],
    decisions: [...input.decisions],
  }
}
