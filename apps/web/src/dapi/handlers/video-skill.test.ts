import { describe, expect, it } from 'vitest'

import { DEFAULT_VIDEO_SKILL } from '@/agent-chat/video-skills'

import { videoSkill } from './video-skill'

function context(projectId = 'project-1') {
  return {
    requireSession: () => ({ project: { id: () => projectId } }),
  } as never
}

describe('video_skill handler', () => {
  it('shares the selection between get and set calls', async () => {
    const ctx = context()
    const initial = await videoSkill({ operation: 'get' }, ctx)
    expect(initial.selection).toEqual(DEFAULT_VIDEO_SKILL)

    const updated = await videoSkill({ operation: 'set', workflow: 'faceless-explainer', style: 'collage', format: '9:16', length: '30s', source: 'website', sourceUrl: 'https://example.com' }, ctx)
    expect(updated.selection).toEqual({ workflow: 'faceless-explainer', style: 'collage', format: '9:16', length: '30s', source: 'website', sourceUrl: 'https://example.com' })
    expect((await videoSkill({ operation: 'get' }, ctx)).selection).toEqual(updated.selection)
  })

  it('supports partial updates', async () => {
    const ctx = context('project-2')
    const updated = await videoSkill({ operation: 'set', format: '1:1' }, ctx)
    expect(updated.selection).toEqual({ ...DEFAULT_VIDEO_SKILL, format: '1:1' })
  })
})
