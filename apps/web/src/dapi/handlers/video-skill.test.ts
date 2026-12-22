import { describe, expect, it } from 'vitest'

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
    expect(initial.selection).toEqual({ workflow: 'code-to-film', style: 'cinematic', format: '16:9' })

    const updated = await videoSkill({ operation: 'set', workflow: 'faceless-explainer', style: 'collage', format: '9:16' }, ctx)
    expect(updated.selection).toEqual({ workflow: 'faceless-explainer', style: 'collage', format: '9:16' })
    expect((await videoSkill({ operation: 'get' }, ctx)).selection).toEqual(updated.selection)
  })

  it('supports partial updates', async () => {
    const ctx = context('project-2')
    const updated = await videoSkill({ operation: 'set', format: '1:1' }, ctx)
    expect(updated.selection).toEqual({ workflow: 'code-to-film', style: 'cinematic', format: '1:1' })
  })
})
