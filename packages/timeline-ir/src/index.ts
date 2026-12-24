/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** Version of the stable, renderer-independent timeline contract. */
export const TIMELINE_IR_VERSION = 1 as const

export type TimelineTrackKind = 'video' | 'audio' | 'overlay'

export interface TimelineClip {
  id: string
  assetId: string
  trackId: string
  startFrame: number
  durationFrames: number
  sourceInFrame: number
  sourceOutFrame: number
  playbackRate?: number
  transition?: string
  effects?: readonly string[]
}

export interface TimelineTrack {
  id: string
  kind: TimelineTrackKind
  name?: string
  clips: TimelineClip[]
}

export interface TimelineScene {
  id: string
  name?: string
  startFrame: number
  durationFrames: number
  tracks: TimelineTrack[]
}

export interface TimelineAsset {
  id: string
  path: string
  kind: 'video' | 'audio' | 'image' | 'generated'
  durationFrames?: number
}

export interface TimelineDocument {
  schemaVersion: typeof TIMELINE_IR_VERSION
  fps: number
  width: number
  height: number
  assets: TimelineAsset[]
  scenes: TimelineScene[]
}

export interface TimelineDiagnostic {
  code: string
  message: string
  path: string
  severity: 'error' | 'warning'
}

export function validateTimeline(document: TimelineDocument): TimelineDiagnostic[] {
  const diagnostics: TimelineDiagnostic[] = []
  if (document.schemaVersion !== TIMELINE_IR_VERSION) {
    diagnostics.push({ code: 'UNSUPPORTED_VERSION', message: 'Unsupported timeline schema version.', path: 'schemaVersion', severity: 'error' })
  }
  if (!Number.isFinite(document.fps) || document.fps <= 0) {
    diagnostics.push({ code: 'INVALID_FPS', message: 'fps must be a positive finite number.', path: 'fps', severity: 'error' })
  }
  if (!Number.isInteger(document.width) || document.width <= 0) {
    diagnostics.push({ code: 'INVALID_WIDTH', message: 'width must be a positive integer.', path: 'width', severity: 'error' })
  }
  if (!Number.isInteger(document.height) || document.height <= 0) {
    diagnostics.push({ code: 'INVALID_HEIGHT', message: 'height must be a positive integer.', path: 'height', severity: 'error' })
  }

  const assetIds = new Set<string>()
  for (const [index, asset] of document.assets.entries()) {
    const path = `assets[${index}]`
    if (assetIds.has(asset.id)) diagnostics.push({ code: 'DUPLICATE_ASSET', message: `Duplicate asset id "${asset.id}".`, path: `${path}.id`, severity: 'error' })
    assetIds.add(asset.id)
    if (!asset.id.trim()) diagnostics.push({ code: 'EMPTY_ASSET_ID', message: 'Asset id must not be empty.', path: `${path}.id`, severity: 'error' })
    if (!asset.path.trim()) diagnostics.push({ code: 'EMPTY_ASSET_PATH', message: 'Asset path must not be empty.', path: `${path}.path`, severity: 'error' })
  }

  const sceneIds = new Set<string>()
  for (const [sceneIndex, scene] of document.scenes.entries()) {
    const scenePath = `scenes[${sceneIndex}]`
    if (sceneIds.has(scene.id)) diagnostics.push({ code: 'DUPLICATE_SCENE', message: `Duplicate scene id "${scene.id}".`, path: `${scenePath}.id`, severity: 'error' })
    sceneIds.add(scene.id)
    if (scene.startFrame < 0 || scene.durationFrames <= 0 || !Number.isInteger(scene.startFrame) || !Number.isInteger(scene.durationFrames)) {
      diagnostics.push({ code: 'INVALID_SCENE_RANGE', message: 'Scene frame range must use non-negative integer frames and a positive duration.', path: scenePath, severity: 'error' })
    }
    const trackIds = new Set<string>()
    const clipIds = new Set<string>()
    for (const [trackIndex, track] of scene.tracks.entries()) {
      const trackPath = `${scenePath}.tracks[${trackIndex}]`
      if (trackIds.has(track.id)) diagnostics.push({ code: 'DUPLICATE_TRACK', message: `Duplicate track id "${track.id}".`, path: `${trackPath}.id`, severity: 'error' })
      trackIds.add(track.id)
      for (const [clipIndex, clip] of track.clips.entries()) {
        const clipPath = `${trackPath}.clips[${clipIndex}]`
        if (clipIds.has(clip.id)) diagnostics.push({ code: 'DUPLICATE_CLIP', message: `Duplicate clip id "${clip.id}".`, path: `${clipPath}.id`, severity: 'error' })
        clipIds.add(clip.id)
        if (!assetIds.has(clip.assetId)) diagnostics.push({ code: 'MISSING_ASSET', message: `Clip references unknown asset "${clip.assetId}".`, path: `${clipPath}.assetId`, severity: 'error' })
        if (clip.trackId !== track.id) diagnostics.push({ code: 'TRACK_MISMATCH', message: 'Clip trackId must match its containing track.', path: `${clipPath}.trackId`, severity: 'error' })
        if (!Number.isInteger(clip.startFrame) || clip.startFrame < 0 || !Number.isInteger(clip.durationFrames) || clip.durationFrames <= 0 || !Number.isInteger(clip.sourceInFrame) || clip.sourceInFrame < 0 || !Number.isInteger(clip.sourceOutFrame) || clip.sourceOutFrame <= clip.sourceInFrame) {
          diagnostics.push({ code: 'INVALID_CLIP_RANGE', message: 'Clip source and timeline ranges must be positive integer frame ranges.', path: clipPath, severity: 'error' })
        }
        if (clip.sourceOutFrame - clip.sourceInFrame !== clip.durationFrames && (clip.playbackRate ?? 1) === 1) {
          diagnostics.push({ code: 'CLIP_DURATION_MISMATCH', message: 'Clip duration must equal source range at playbackRate 1.', path: clipPath, severity: 'warning' })
        }
      }
    }
  }
  return diagnostics
}

function timecode(frame: number, fps: number): string {
  const total = Math.max(0, Math.round(frame))
  const frames = total % Math.round(fps)
  const seconds = Math.floor(total / Math.round(fps))
  const ss = seconds % 60
  const mm = Math.floor(seconds / 60) % 60
  const hh = Math.floor(seconds / 3600)
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}:${String(frames).padStart(2, '0')}`
}

function parseTimecode(value: string, fps: number): number | null {
  const match = /^(\d+):(\d{2}):(\d{2}):(\d{2})$/.exec(value)
  if (!match) return null
  const [, hh, mm, ss, ff] = match
  const frame = (((Number(hh) * 60 + Number(mm)) * 60 + Number(ss)) * Math.round(fps)) + Number(ff)
  return Number.isFinite(frame) ? frame : null
}

/** Export the video cuts of a scene as a simple CMX3600-compatible EDL. */
export function exportCmx3600(document: TimelineDocument, sceneId = document.scenes[0]?.id): string {
  const scene = document.scenes.find((candidate) => candidate.id === sceneId)
  if (!scene) throw new Error(`Scene "${sceneId ?? ''}" not found.`)
  const lines = [`TITLE: ${scene.name ?? scene.id}`, `FCM: NON-DROP FRAME`]
  let event = 1
  for (const track of scene.tracks.filter((candidate) => candidate.kind === 'video' || candidate.kind === 'overlay')) {
    for (const clip of [...track.clips].sort((a, b) => a.startFrame - b.startFrame)) {
      const reel = document.assets.find((asset) => asset.id === clip.assetId)?.id ?? clip.assetId
      const transition = clip.transition ? ` ${clip.transition}` : '  C'
      lines.push(`${String(event).padStart(3, '0')}  ${reel.slice(0, 8).padEnd(8, ' ')} V     ${timecode(clip.sourceInFrame, document.fps)} ${timecode(clip.sourceOutFrame, document.fps)} ${timecode(clip.startFrame, document.fps)} ${timecode(clip.startFrame + clip.durationFrames, document.fps)}${transition}`)
      event += 1
    }
  }
  return `${lines.join('\n')}\n`
}

/** Parse the cut events of a CMX3600 EDL into a single-scene timeline document. */
export function importCmx3600(edl: string, options: { fps: number; width?: number; height?: number; sceneId?: string } ): { document: TimelineDocument; diagnostics: TimelineDiagnostic[] } {
  const diagnostics: TimelineDiagnostic[] = []
  const assets: TimelineAsset[] = []
  const clips: TimelineClip[] = []
  const lines = edl.split(/\r?\n/)
  let sceneName = options.sceneId ?? 'scene-1'
  for (const line of lines) {
    if (line.startsWith('TITLE:')) sceneName = line.slice(6).trim() || sceneName
    const match = /^(\d+)\s+(\S+)\s+V\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+C/.exec(line)
    if (!match) continue
    const [, event, reel, sourceInText, sourceOutText, recordInText, recordOutText] = match
    const sourceInFrame = parseTimecode(sourceInText, options.fps)
    const sourceOutFrame = parseTimecode(sourceOutText, options.fps)
    const startFrame = parseTimecode(recordInText, options.fps)
    const recordOutFrame = parseTimecode(recordOutText, options.fps)
    if ([sourceInFrame, sourceOutFrame, startFrame, recordOutFrame].some((value) => value === null) || sourceOutFrame! <= sourceInFrame! || recordOutFrame! <= startFrame!) {
      diagnostics.push({ code: 'INVALID_EDL_EVENT', message: `Could not parse EDL event ${event}.`, path: `event:${event}`, severity: 'error' })
      continue
    }
    if (!assets.some((asset) => asset.id === reel)) assets.push({ id: reel, path: reel, kind: 'video' })
    clips.push({ id: `clip-${event}`, assetId: reel, trackId: 'video-1', startFrame: startFrame!, durationFrames: recordOutFrame! - startFrame!, sourceInFrame: sourceInFrame!, sourceOutFrame: sourceOutFrame! })
  }
  const durationFrames = clips.reduce((end, clip) => Math.max(end, clip.startFrame + clip.durationFrames), 1)
  const document: TimelineDocument = {
    schemaVersion: TIMELINE_IR_VERSION,
    fps: options.fps,
    width: options.width ?? 1920,
    height: options.height ?? 1080,
    assets,
    scenes: [{ id: options.sceneId ?? 'scene-1', name: sceneName, startFrame: 0, durationFrames, tracks: [{ id: 'video-1', kind: 'video', clips }] }],
  }
  diagnostics.push(...validateTimeline(document))
  return { document, diagnostics }
}
