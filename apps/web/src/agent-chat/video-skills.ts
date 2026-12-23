export type VideoWorkflow =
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

export type VideoSkillSelection = { workflow: VideoWorkflow; style: VideoStyle; format: VideoFormat }

export const VIDEO_WORKFLOWS: Array<{ id: VideoWorkflow; label: string; description: string }> = [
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

export const DEFAULT_VIDEO_SKILL: VideoSkillSelection = { workflow: 'code-to-film', style: 'cinematic', format: '16:9' }

/**
 * Keeps a progress question from being interpreted as a request to end the
 * production turn. The agent must either continue the requested work or make
 * the concrete blocker actionable for the user.
 */
export const VIDEO_CONTINUATION_POLICY =
  'Continue the requested production until it is complete. A progress/status question is an update request, not a stop request. After reporting progress, resume the next pending step in the same turn. Stop only when the user explicitly asks to stop or when a real user decision/permission is required. In that case, state the exact blocked action, ask one concise question, and resume automatically after the answer. Never claim completion while required work or evidence remains.'

export function videoSkillPrompt(selection: VideoSkillSelection): string {
  const workflow = VIDEO_WORKFLOWS.find((item) => item.id === selection.workflow)
  const style = VIDEO_STYLES.find((item) => item.id === selection.style)
  const format = VIDEO_FORMATS.find((item) => item.id === selection.format)
  return [
    '[Orbital video skill]',
    `Workflow: ${workflow?.label ?? selection.workflow}`,
    `Style: ${style?.label ?? selection.style}`,
    `Format: ${format?.label ?? selection.format}`,
    'Use the selected workflow and style as constraints. Keep the project source-editable, run check and capture before claiming completion, and report visual evidence.',
    VIDEO_CONTINUATION_POLICY,
    '',
  ].join('\n')
}
