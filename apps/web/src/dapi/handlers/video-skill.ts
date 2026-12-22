import { setVideoSkillFor, videoSkillFor } from '@/agent-chat/video-skill-state'

import type { ToolHandler } from '../handler'

export const videoSkill: ToolHandler<'video_skill'> = async (args, ctx) => {
  const session = ctx.requireSession()
  const projectId = session.project.id()
  const current = videoSkillFor(projectId)
  if (args.operation === 'get') return { projectId, selection: current }
  const selection = {
    workflow: args.workflow ?? current.workflow,
    style: args.style ?? current.style,
    format: args.format ?? current.format,
  }
  setVideoSkillFor(projectId, selection)
  return { projectId, selection }
}
