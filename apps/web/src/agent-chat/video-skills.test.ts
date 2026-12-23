import { describe, expect, it } from 'vitest'
import { DEFAULT_VIDEO_SKILL, VIDEO_CONTINUATION_POLICY, VIDEO_STYLES, VIDEO_WORKFLOWS, videoSkillPrompt } from './video-skills'

describe('video skill catalog', () => {
  it('offers workflow and style choices', () => {
    expect(VIDEO_WORKFLOWS.length).toBeGreaterThanOrEqual(5)
    expect(VIDEO_STYLES.length).toBeGreaterThanOrEqual(5)
    expect(DEFAULT_VIDEO_SKILL.workflow).toBe('none')
  })

  it('adds nothing to the prompt when the workflow is none', () => {
    expect(videoSkillPrompt(DEFAULT_VIDEO_SKILL)).toBe('')
  })

  it('turns a selection into an explicit agent contract', () => {
    const prompt = videoSkillPrompt({ workflow: 'faceless-explainer', style: 'collage', format: '9:16', length: '30s', source: 'website', sourceUrl: ' https://example.com ' })
    expect(prompt).toContain('Workflow: Faceless explainer')
    expect(prompt).toContain('Style: Collage explainer')
    expect(prompt).toContain('Format: Vertical 9:16')
    expect(prompt).toContain('Length: 30s')
    expect(prompt).toContain('Source: website https://example.com\n')
    expect(prompt).toContain('three genuinely different story directions')
    expect(prompt).toContain('check and capture')
    expect(prompt).toContain(VIDEO_CONTINUATION_POLICY)
    expect(prompt).toContain('progress/status question is an update request, not a stop request')
  })
})
