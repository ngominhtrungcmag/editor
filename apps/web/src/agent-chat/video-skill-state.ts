import { createSignal } from 'solid-js'

import type { VideoSkillSelection } from './video-skills'
import { DEFAULT_VIDEO_SKILL } from './video-skills'

const [selections, setSelections] = createSignal<Record<string, VideoSkillSelection>>({})

export function videoSkillFor(projectId: string): VideoSkillSelection {
  return selections()[projectId] ?? DEFAULT_VIDEO_SKILL
}

export function setVideoSkillFor(projectId: string, selection: VideoSkillSelection): void {
  setSelections((current) => ({ ...current, [projectId]: selection }))
}
