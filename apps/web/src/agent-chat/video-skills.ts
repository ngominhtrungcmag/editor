export type VideoWorkflow =
  | 'none'
  | 'code-to-film'
  | 'product-launch'
  | 'faceless-explainer'
  | 'talking-head-recut'
  | 'motion-graphics'
  | 'social-short'

export type VideoStyle =
  | 'cinematic'
  | 'editorial'
  | 'collage'
  | '3d-brand'
  | 'minimal'
  | 'documentary'

export type VideoFormat = '16:9' | '9:16' | '1:1' | '4:5'

export type VideoLength = 'auto' | '15s' | '30s' | '60s'

export type VideoSource = 'project' | 'website' | 'files'

export type VideoSkillSelection = {
  /** 'none' sends the prompt as typed; the other fields are kept for when setup is turned back on. */
  workflow: VideoWorkflow
  style: VideoStyle
  format: VideoFormat
  length: VideoLength
  source: VideoSource
  sourceUrl: string
}

export const VIDEO_WORKFLOWS: Array<{ id: Exclude<VideoWorkflow, 'none'>; label: string; description: string }> = [
  { id: 'code-to-film', label: 'Code → film', description: 'Turn a code project, PR or product flow into an editable film.' },
  { id: 'product-launch', label: 'Product launch', description: 'Create a product intro, demo or website showcase.' },
  { id: 'faceless-explainer', label: 'Faceless explainer', description: 'Explain a topic with designed visuals, diagrams and narration.' },
  { id: 'talking-head-recut', label: 'Talking-head recut', description: 'Package interview or podcast footage with overlays and captions.' },
  { id: 'motion-graphics', label: 'Motion graphics', description: 'Make a short title, chart, logo sting or kinetic type piece.' },
  { id: 'social-short', label: 'Social short', description: 'Build a vertical short with a fast hook and caption-safe framing.' },
]

export const VIDEO_STYLES: Array<{ id: VideoStyle; label: string; description: string }> = [
  { id: 'cinematic', label: 'Cinematic', description: 'Controlled camera, depth, light and motivated cuts.' },
  { id: 'editorial', label: 'Editorial', description: 'Clear hierarchy, restrained motion and strong typography.' },
  { id: 'collage', label: 'Collage explainer', description: 'Layered media, paper-like composition and visual rhythm.' },
  { id: '3d-brand', label: '3D brand', description: 'Spatial camera moves, product depth and polished lighting.' },
  { id: 'minimal', label: 'Minimal', description: 'Few elements, generous space and deliberate timing.' },
  { id: 'documentary', label: 'Documentary', description: 'Natural pacing, evidence-led visuals and readable captions.' },
]

export const VIDEO_FORMATS: Array<{ id: VideoFormat; label: string; description: string }> = [
  { id: '16:9', label: 'Landscape 16:9', description: 'YouTube, presentation and desktop video.' },
  { id: '9:16', label: 'Vertical 9:16', description: 'Shorts, Reels and TikTok.' },
  { id: '1:1', label: 'Square 1:1', description: 'Square social posts and feeds.' },
  { id: '4:5', label: 'Portrait 4:5', description: 'Portrait feed posts with more vertical room.' },
]

export const VIDEO_LENGTHS: Array<{ id: VideoLength; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: '15s', label: '15s' },
  { id: '30s', label: '30s' },
  { id: '60s', label: '60s' },
]

export const DEFAULT_VIDEO_SKILL: VideoSkillSelection = {
  workflow: 'none',
  style: 'cinematic',
  format: '16:9',
  length: 'auto',
  source: 'project',
  sourceUrl: '',
}

/**
 * Keeps a progress question from being interpreted as a request to end the
 * production turn. The agent must either continue the requested work or make
 * the concrete blocker actionable for the user.
 */
export const VIDEO_CONTINUATION_POLICY =
  'Continue the requested production until it is complete. A progress/status question is an update request, not a stop request. After reporting progress, resume the next pending step in the same turn. Stop only when the user explicitly asks to stop or when a real user decision/permission is required. In that case, state the exact blocked action, ask one concise question, and resume automatically after the answer. Never claim completion while required work or evidence remains.'

export const VIDEO_DIRECTION_POLICY =
  'For a new film longer than about 15 seconds, before editing source, propose three genuinely different story directions and wait for the user to pick one. Ask with your question tool when you have one, as a single question headed "Pick a direction", with your recommendation first and "(Recommended)" after its name. Describe each in one sentence on what the viewer sees first, then its beats on a new line as "hook → … → end". Skip this for edits to an existing film, when the user gave a script or storyboard, when a direction was already picked in this chat, or when the user asked for no stops.'

function sourceLine({ source, sourceUrl }: VideoSkillSelection): string {
  if (source === 'files') return 'the files attached to this chat'
  if (source === 'project') return 'the current project'
  return sourceUrl.trim() ? `website ${sourceUrl.trim()}` : 'a website; ask the user for its URL'
}

function workflowGuide(selection: VideoSkillSelection): string | undefined {
  if (selection.workflow === 'motion-graphics') {
    return 'Read docs/skills/orbital-animation.md in the Orbital docs before you build.'
  }
  return undefined
}

/** The chip's one-line summary of an active setup. */
export function videoSkillSummary(selection: VideoSkillSelection): string {
  const label = (items: Array<{ id: string; label: string }>, id: string) => items.find((item) => item.id === id)?.label ?? id
  return [
    label(VIDEO_WORKFLOWS, selection.workflow),
    label(VIDEO_STYLES, selection.style),
    selection.format,
    selection.length === 'auto' ? 'Auto length' : selection.length,
  ].join(' · ')
}

export function videoSkillPrompt(selection: VideoSkillSelection): string {
  if (selection.workflow === 'none') return ''
  const workflow = VIDEO_WORKFLOWS.find((item) => item.id === selection.workflow)
  const style = VIDEO_STYLES.find((item) => item.id === selection.style)
  const format = VIDEO_FORMATS.find((item) => item.id === selection.format)
  const guide = workflowGuide(selection)
  return [
    '[Orbital video skill]',
    `Workflow: ${workflow?.label ?? selection.workflow}`,
    `Style: ${style?.label ?? selection.style}`,
    `Format: ${format?.label ?? selection.format}`,
    `Length: ${selection.length === 'auto' ? 'choose what fits the content' : selection.length}`,
    `Source: ${sourceLine(selection)}`,
    'Use the selected workflow and style as constraints. Keep the project source-editable, run check and capture before claiming completion, and report visual evidence.',
    ...(guide ? [guide] : []),
    VIDEO_DIRECTION_POLICY,
    VIDEO_CONTINUATION_POLICY,
    '',
  ].join('\n')
}
