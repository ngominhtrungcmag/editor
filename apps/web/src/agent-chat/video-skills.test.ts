import { describe, expect, it } from 'vitest'
import { DEFAULT_VIDEO_SKILL, VIDEO_CONTINUATION_POLICY, VIDEO_STYLES, VIDEO_WORKFLOWS, videoSkillPrompt } from './video-skills'

const DOC_PAGES = import.meta.glob('../../../../docs/**/*.md', { eager: true, query: '?raw', import: 'default' })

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

  it('names only documentation pages that exist on disk', () => {
    for (const workflow of VIDEO_WORKFLOWS) {
      const prompt = videoSkillPrompt({
        workflow: workflow.id,
        style: 'minimal',
        format: '16:9',
        length: 'auto',
        source: 'project',
        sourceUrl: '',
      })
      const pages = [...prompt.matchAll(/docs\/[A-Za-z0-9_./-]+\.md/g)].map(([page]) => page)
      for (const page of pages) expect(Object.keys(DOC_PAGES).some((path) => path.endsWith(page))).toBe(true)
    }

    const motionPrompt = videoSkillPrompt({
      workflow: 'motion-graphics',
      style: 'minimal',
      format: '16:9',
      length: 'auto',
      source: 'project',
      sourceUrl: '',
    })
    expect(motionPrompt).toContain('docs/skills/orbital-animation.md')
  })
})
