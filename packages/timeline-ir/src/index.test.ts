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

  it('reports duplicate ids, range errors, track mismatches and duration warnings', () => {
    const broken = structuredClone(fixture)
    broken.assets.push({ id: 'camera-a', path: '', kind: 'video' })
    broken.scenes[0]!.tracks[0]!.clips[0] = {
      ...broken.scenes[0]!.tracks[0]!.clips[0]!,
      trackId: 'other-track', sourceInFrame: 20, sourceOutFrame: 10, durationFrames: 0,
    }
    const codes = validateTimeline(broken).map((diagnostic) => diagnostic.code)
    expect(codes).toEqual(expect.arrayContaining([
      'DUPLICATE_ASSET', 'EMPTY_ASSET_PATH', 'TRACK_MISMATCH', 'INVALID_CLIP_RANGE',
    ]))
  })

  it('imports invalid EDL events as diagnostics and keeps valid events', () => {
    const result = importCmx3600([
      'TITLE: Mixed',
      '001  A      V     00:00:00:00 00:00:01:00 00:00:00:00 00:00:01:00 C',
      '002  A      V     invalid 00:00:01:00 00:00:01:00 00:00:02:00 C',
    ].join('\n'), { fps: 30 })
    expect(result.document.scenes[0]!.tracks[0]!.clips).toHaveLength(1)
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'INVALID_EDL_EVENT', severity: 'error' }),
    ]))
  })

  it('exports only video and overlay tracks in timeline order', () => {
    const document = structuredClone(fixture)
    document.scenes[0]!.tracks.push({
      id: 'audio-1', kind: 'audio', clips: [{ ...fixture.scenes[0]!.tracks[0]!.clips[0]!, id: 'audio-cut', trackId: 'audio-1', startFrame: 0 }],
    })
    document.scenes[0]!.tracks.push({
      id: 'overlay-1', kind: 'overlay', clips: [{ ...fixture.scenes[0]!.tracks[0]!.clips[0]!, id: 'overlay-cut', trackId: 'overlay-1', startFrame: 90 }],
    })
    const edl = exportCmx3600(document)
    expect(edl).toContain('001')
    expect(edl).toContain('002')
    expect(edl).not.toContain('audio-cut')
  })

  it('rejects an unknown scene when exporting', () => {
    expect(() => exportCmx3600(fixture, 'missing')).toThrow('Scene "missing" not found.')
  })

  it('reports unsupported schema and invalid document dimensions', () => {
    const broken = structuredClone(fixture)
    broken.schemaVersion = 99 as never
    broken.fps = 0
    broken.width = 0
    broken.height = 1.5
    const codes = validateTimeline(broken).map((diagnostic) => diagnostic.code)
    expect(codes).toEqual(expect.arrayContaining(['UNSUPPORTED_VERSION', 'INVALID_FPS', 'INVALID_WIDTH', 'INVALID_HEIGHT']))
  })
})
