/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import {
  TIMELINE_STATE_VERSION,
  createTimelineState,
  restoreTimelineState,
  serializeTimelineState,
  validateTimelineState,
} from './state';

describe('timeline state model', () => {
  it('round-trips serialize/restore with zero precision loss on integer frames and rational timebase', () => {
    const state = createTimelineState({
      revision: 3,
      timebase: { fpsNum: 30000, fpsDen: 1001 },
      durationInFrames: 1800,
      tracks: [
        { id: 'v1', name: 'Video 1', kind: 'video', order: 0 },
        { id: 'a1', name: 'Audio 1', kind: 'audio', order: 1, muted: false },
      ],
      items: [
        {
          id: 'clip-1',
          trackId: 'v1',
          type: 'video',
          name: 'Intro',
          timing: { startFrame: 0, durationInFrames: 90, sourceInFrame: 15, sourceOutFrame: 105 },
          assetRef: { assetId: 'asset-video-1', kind: 'video', sourcePath: 'assets/intro.mp4' },
          transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 },
          effects: [{ id: 'fx-1', type: 'blur', enabled: true, params: { radius: 4 } }],
        },
        {
          id: 'clip-2',
          trackId: 'v1',
          type: 'video',
          name: 'Main',
          timing: { startFrame: 90, durationInFrames: 150 },
          assetRef: { assetId: 'asset-video-2', kind: 'video' },
        },
      ],
      markers: [{
        id: 'm-1',
        frame: 90,
        label: 'Beat Drop',
        color: '#6E56CF',
        kind: 'event',
        source: 'transcript',
        anchor: { cueId: 'cue-1', sceneId: 'talk', wordIndex: 2 },
      }],
      selection: { itemIds: ['clip-1'], trackIds: ['v1'], markerIds: ['m-1'] },
    });

    const json = serializeTimelineState(state);
    const restored = restoreTimelineState(json);

    expect(restored).toEqual(state);
    expect(restored.version).toBe(TIMELINE_STATE_VERSION);
    expect(restored.timebase).toEqual({ fpsNum: 30000, fpsDen: 1001 });
    expect(
      validateTimelineState(restored, new Set(['asset-video-1', 'asset-video-2'])),
    ).toEqual({ ok: true, diagnostics: [] });
  });

  it('rejects malformed JSON, wrong version, or invalid shape in restoreTimelineState', () => {
    expect(() => restoreTimelineState('{not-json')).toThrow(/Invalid timeline JSON/);
    expect(() => restoreTimelineState('[]')).toThrow(/plain object/);
    expect(() => restoreTimelineState(JSON.stringify({ version: 2 }))).toThrow(/version/);
    expect(() =>
      restoreTimelineState(
        JSON.stringify({
          version: 1,
          revision: 0,
          timebase: { fpsNum: 0, fpsDen: 1 },
          durationInFrames: 10,
          tracks: [],
          items: [],
          markers: [],
          selection: { itemIds: [], trackIds: [] },
        }),
      ),
    ).toThrow(/timebase/);
  });

  it('reports diagnostics for overlaps, invalid timing, duplicate IDs, and broken references', () => {
    const broken = createTimelineState({
      timebase: { fpsNum: 0, fpsDen: 1 },
      durationInFrames: 120,
      tracks: [
        { id: 'v1', name: 'Video', kind: 'video', order: 0 },
        { id: 'v1', name: 'Dup Video', kind: 'video', order: 1 },
      ],
      items: [
        {
          id: 'item-a',
          trackId: 'v1',
          type: 'video',
          name: 'A',
          timing: { startFrame: 0, durationInFrames: 60 },
          assetRef: { assetId: 'missing-asset', kind: 'video' },
        },
        {
          id: 'item-b',
          trackId: 'v1',
          type: 'video',
          name: 'B',
          timing: { startFrame: 30, durationInFrames: 60 },
        },
        {
          id: 'item-c',
          trackId: 'missing-track',
          type: 'rect',
          name: 'C',
          timing: { startFrame: -5, durationInFrames: 0 },
        },
      ],
      markers: [{ id: 'm1', frame: -1, label: 'Bad' }],
      selection: {
        itemIds: ['missing-item'],
        trackIds: ['missing-track-sel'],
        markerIds: ['missing-marker'],
      },
    });

    const result = validateTimelineState(broken, new Set(['known-asset']));
    expect(result.ok).toBe(false);
    const codes = new Set(result.diagnostics.map((d) => d.code));
    expect(codes).toEqual(
      new Set([
        'INVALID_TIMEBASE',
        'DUPLICATE_ID',
        'INVALID_ASSET_REF',
        'ITEM_OVERLAP',
        'INVALID_TRACK_REF',
        'INVALID_TIMING',
        'INVALID_SELECTION_REF',
      ]),
    );
  });

  it('reports invalid event metadata while accepting legacy markers', () => {
    const valid = createTimelineState({ markers: [{ id: 'legacy', frame: 0, label: 'Start' }] });
    expect(validateTimelineState(valid).ok).toBe(true);

    const broken = createTimelineState({
      markers: [{
        id: 'event',
        frame: 0,
        label: '',
        kind: 'unknown' as 'event',
        anchor: { wordIndex: -1 },
      }],
    });
    const result = validateTimelineState(broken);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((diagnostic) => diagnostic.code === 'INVALID_MARKER')).toBe(true);
  });
});
