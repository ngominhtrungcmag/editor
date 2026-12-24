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

/** A finding produced by visual review for one scene or representative frame. */
export interface AgentReviewFinding {
  sceneId: string
  frame?: number
  severity: 'info' | 'warning' | 'error'
  message: string
  remediation?: string
}

/** Versioned review output that can be passed between CLI, UI and MCP adapters. */
export interface AgentReviewReport {
  schemaVersion: typeof AGENT_RUNTIME_VERSION
  revision: number
  findings: AgentReviewFinding[]
}

export type AgentManifestParseResult = {
  manifest: AgentProjectManifest | null
  errors: string[]
}

/** Parses the JSON stored at `.orbital/agent-manifest.json` without performing I/O. */
export function parseAgentManifestJson(raw: string): AgentManifestParseResult {
  let value: unknown
  try {
    value = JSON.parse(raw) as unknown
  } catch (error) {
    return {
      manifest: null,
      errors: [`Invalid agent manifest JSON: ${error instanceof Error ? error.message : String(error)}`],
    }
  }

  if (!isRecord(value)) return { manifest: null, errors: ['Agent manifest must be a JSON object.'] }
  const candidate = value as Partial<AgentProjectManifest>
  const errors = validateAgentManifestShape(candidate)
  if (errors.length > 0) return { manifest: null, errors }
  return { manifest: candidate as AgentProjectManifest, errors: [] }
}

/** Serializes a validated manifest with stable indentation for source control. */
export function serializeAgentManifest(manifest: AgentProjectManifest): string {
  const errors = validateAgentManifest(manifest)
  if (errors.length > 0) throw new Error(`Cannot serialize invalid agent manifest: ${errors.join(' ')}`)
  return `${JSON.stringify(manifest, null, 2)}\n`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateAgentManifestShape(candidate: Partial<AgentProjectManifest>): string[] {
  const errors: string[] = []
  if (candidate.schemaVersion !== AGENT_RUNTIME_VERSION) errors.push('Unsupported agent manifest schemaVersion.')
  for (const field of ['projectId', 'entryFile', 'goal'] as const) {
    if (typeof candidate[field] !== 'string') errors.push(`${field} must be a string.`)
  }
  if (!AGENT_PHASES.includes(candidate.currentPhase as AgentPhase)) errors.push('currentPhase is invalid.')
  if (!Array.isArray(candidate.scenes)) errors.push('scenes must be an array.')
  if (!Array.isArray(candidate.assets)) errors.push('assets must be an array.')
  if (!isRecord(candidate.constraints)) errors.push('constraints must be an object.')
  if (errors.length > 0) return errors

  const scenes = candidate.scenes as unknown[]
  for (const [index, scene] of scenes.entries()) {
    if (!isRecord(scene)) {
      errors.push(`scenes[${index}] must be an object.`)
      continue
    }
    if (typeof scene.id !== 'string') errors.push(`scenes[${index}].id must be a string.`)
    if (typeof scene.title !== 'string') errors.push(`scenes[${index}].title must be a string.`)
    if (typeof scene.intent !== 'string') errors.push(`scenes[${index}].intent must be a string.`)
    if (!Array.isArray(scene.acceptance) || scene.acceptance.some((item) => typeof item !== 'string')) {
      errors.push(`scenes[${index}].acceptance must be an array of strings.`)
    }
  }
  const assets = candidate.assets as unknown[]
  for (const [index, asset] of assets.entries()) {
    if (!isRecord(asset)) {
      errors.push(`assets[${index}] must be an object.`)
      continue
    }
    if (typeof asset.id !== 'string') errors.push(`assets[${index}].id must be a string.`)
    if (typeof asset.path !== 'string') errors.push(`assets[${index}].path must be a string.`)
    if (!['video', 'audio', 'image', 'font', 'data', 'generated'].includes(String(asset.kind))) {
      errors.push(`assets[${index}].kind is invalid.`)
    }
    if (!['project', 'local', 'byok', 'cloud'].includes(String(asset.source))) {
      errors.push(`assets[${index}].source is invalid.`)
    }
    if (typeof asset.required !== 'boolean') errors.push(`assets[${index}].required must be boolean.`)
  }
  const constraints = candidate.constraints as Record<string, unknown>
  for (const field of ['localOnly', 'allowPaidGeneration', 'requireVisualReview', 'requireFinalRender']) {
    if (typeof constraints[field] !== 'boolean') errors.push(`constraints.${field} must be boolean.`)
  }
  if (errors.length > 0) return errors

  const semanticErrors = validateAgentManifest(candidate as AgentProjectManifest)
  errors.push(...semanticErrors)
  return errors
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
