import { describe, expect, it } from 'vitest'
import { DEFAULT_VIDEO_SKILL, VIDEO_CONTINUATION_POLICY, VIDEO_STYLES, VIDEO_WORKFLOWS, videoSkillPrompt } from './video-skills'

describe('video skill catalog', () => {
  it('offers workflow and style choices', () => {
    expect(VIDEO_WORKFLOWS.length).toBeGreaterThanOrEqual(5)
    expect(VIDEO_STYLES.length).toBeGreaterThanOrEqual(5)
    expect(DEFAULT_VIDEO_SKILL.workflow).toBe('code-to-film')
  })

  it('turns a selection into an explicit agent contract', () => {
    const prompt = videoSkillPrompt({ workflow: 'faceless-explainer', style: 'collage', format: '9:16' })
    expect(prompt).toContain('Workflow: Faceless explainer')
    expect(prompt).toContain('Style: Collage explainer')
    expect(prompt).toContain('Format: Vertical 9:16')
    expect(prompt).toContain('check and capture')
    expect(prompt).toContain(VIDEO_CONTINUATION_POLICY)
    expect(prompt).toContain('progress/status question is an update request, not a stop request')
  })
})
