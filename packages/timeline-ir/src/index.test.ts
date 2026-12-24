import { describe, expect, it } from 'vitest'

import { TIMELINE_IR_VERSION, exportCmx3600, importCmx3600, validateTimeline, type TimelineDocument } from './index'

const fixture: TimelineDocument = {
  schemaVersion: TIMELINE_IR_VERSION,
  fps: 30,
  width: 1920,
  height: 1080,
  assets: [{ id: 'camera-a', path: 'assets/a.mp4', kind: 'video' }],
  scenes: [{
    id: 'intro',
    name: 'Intro',
    startFrame: 0,
    durationFrames: 90,
    tracks: [{
      id: 'video-1',
      kind: 'video',
      clips: [{ id: 'clip-1', assetId: 'camera-a', trackId: 'video-1', startFrame: 0, durationFrames: 90, sourceInFrame: 30, sourceOutFrame: 120 }],
    }],
  }],
}

describe('timeline IR', () => {
  it('validates a complete scene and catches missing asset references', () => {
    expect(validateTimeline(fixture)).toEqual([])
    const broken = structuredClone(fixture)
    broken.scenes[0]!.tracks[0]!.clips[0]!.assetId = 'missing'
    expect(validateTimeline(broken).some((diagnostic) => diagnostic.code === 'MISSING_ASSET')).toBe(true)
  })

  it('round-trips a basic video cut through CMX3600', () => {
    const edl = exportCmx3600(fixture)
    expect(edl).toContain('TITLE: Intro')
    expect(edl).toContain('00:00:01:00 00:00:04:00')
    const imported = importCmx3600(edl, { fps: 30, sceneId: 'intro' })
    expect(imported.diagnostics).toEqual([])
    expect(imported.document.scenes[0]!.tracks[0]!.clips[0]).toMatchObject({
      sourceInFrame: 30,
      sourceOutFrame: 120,
      startFrame: 0,
      durationFrames: 90,
    })
  })
})
