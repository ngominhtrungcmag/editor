/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { createTimelineCommandManager } from './commands';
import { createTimelineState } from './state';

describe('Timeline command API and undo/redo (S5-02)', () => {
  it('supports UI, agent, and system origins executing all timeline commands through the same API', () => {
    const manager = createTimelineCommandManager(
      createTimelineState({
        timebase: { fpsNum: 30, fpsDen: 1 },
      }),
    );

    const r1 = manager.execute(
      {
        type: 'add-track',
        track: { id: 'track-v1', name: 'Video 1', kind: 'video', order: 0 },
      },
      'ui',
    );
    expect(r1.ok).toBe(true);
    expect(r1.origin).toBe('ui');
    expect(r1.revision).toBe(1);

    const r2 = manager.execute(
      {
        type: 'add-track',
        track: { id: 'track-v2', name: 'Video 2', kind: 'video', order: 1 },
      },
      'agent',
    );
    expect(r2.ok).toBe(true);
    expect(r2.origin).toBe('agent');
    expect(r2.revision).toBe(2);

    const r3 = manager.execute(
      {
        type: 'add-item',
        item: {
          id: 'clip-1',
          trackId: 'track-v1',
          type: 'video',
          name: 'Intro',
          timing: { startFrame: 0, durationInFrames: 60 },
        },
      },
      'agent',
    );
    expect(r3.ok).toBe(true);
    if (r3.ok) {
      expect(r3.state.durationInFrames).toBe(60);
    }

    const r4 = manager.execute(
      {
        type: 'update-item',
        itemId: 'clip-1',
        patch: { name: 'Intro Edited', timing: { startFrame: 0, durationInFrames: 90 } },
      },
      'ui',
    );
    expect(r4.ok).toBe(true);
    if (r4.ok) {
      expect(r4.state.items[0]?.name).toBe('Intro Edited');
      expect(r4.state.durationInFrames).toBe(90);
    }

    const r5 = manager.execute(
      {
        type: 'move-item',
        itemId: 'clip-1',
        trackId: 'track-v2',
        startFrame: 30,
      },
      'agent',
    );
    expect(r5.ok).toBe(true);
    if (r5.ok) {
      expect(r5.state.items[0]?.trackId).toBe('track-v2');
      expect(r5.state.items[0]?.timing.startFrame).toBe(30);
      expect(r5.state.durationInFrames).toBe(120);
    }

    const r6 = manager.execute(
      {
        type: 'add-marker',
        marker: { id: 'm-1', frame: 30, label: 'Beat' },
      },
      'system',
    );
    expect(r6.ok).toBe(true);

    const r7 = manager.execute(
      {
        type: 'set-selection',
        selection: { itemIds: ['clip-1'], trackIds: ['track-v2'], markerIds: ['m-1'] },
      },
      'ui',
    );
    expect(r7.ok).toBe(true);

    const r8 = manager.execute({ type: 'remove-marker', markerId: 'm-1' }, 'agent');
    expect(r8.ok).toBe(true);
    if (r8.ok) {
      expect(r8.state.markers).toHaveLength(0);
      expect(r8.state.selection.markerIds).toEqual([]);
    }

    const r9 = manager.execute({ type: 'remove-item', itemId: 'clip-1' }, 'ui');
    expect(r9.ok).toBe(true);
    if (r9.ok) {
      expect(r9.state.items).toHaveLength(0);
      expect(r9.state.selection.itemIds).toEqual([]);
    }

    const r10 = manager.execute(
      { type: 'remove-track', trackId: 'track-v2', removeItems: true },
      'agent',
    );
    expect(r10.ok).toBe(true);
    expect(manager.getRevision()).toBe(10);
    expect(manager.getState().tracks.map((t) => t.id)).toEqual(['track-v1']);
  });

  it('rejects invalid commands without mutating state, incrementing revision, or notifying listeners', () => {
    const knownAssets = new Set(['asset-ok']);
    const manager = createTimelineCommandManager(
      createTimelineState({
        tracks: [{ id: 'track-v1', name: 'Video 1', kind: 'video', order: 0 }],
        items: [
          {
            id: 'clip-1',
            trackId: 'track-v1',
            type: 'video',
            name: 'Clip 1',
            timing: { startFrame: 0, durationInFrames: 50 },
          },
        ],
        durationInFrames: 50,
      }),
      { knownAssetIds: () => knownAssets },
    );

    const listener = vi.fn();
    manager.subscribe(listener);
    const beforeState = manager.getState();

    // Missing track ref
    const missingTrack = manager.execute({
      type: 'add-item',
      item: {
        id: 'clip-bad-track',
        trackId: 'track-missing',
        type: 'video',
        name: 'Bad Track',
        timing: { startFrame: 60, durationInFrames: 20 },
      },
    });
    expect(missingTrack.ok).toBe(false);
    if (!missingTrack.ok) {
      expect(missingTrack.error.code).toBe('INVALID_TRACK_REF');
    }

    // Item overlap
    const overlap = manager.execute(
      {
        type: 'add-item',
        item: {
          id: 'clip-overlap',
          trackId: 'track-v1',
          type: 'video',
          name: 'Overlap',
          timing: { startFrame: 25, durationInFrames: 30 },
        },
      },
      'agent',
    );
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) {
      expect(overlap.error.code).toBe('ITEM_OVERLAP');
    }

    // Unknown asset ref
    const unknownAsset = manager.execute({
      type: 'add-item',
      item: {
        id: 'clip-unknown-asset',
        trackId: 'track-v1',
        type: 'video',
        name: 'Unknown Asset',
        timing: { startFrame: 60, durationInFrames: 20 },
        assetRef: { assetId: 'asset-missing', kind: 'video' },
      },
    });
    expect(unknownAsset.ok).toBe(false);
    if (!unknownAsset.ok) {
      expect(unknownAsset.error.code).toBe('INVALID_ASSET_REF');
    }

    // Remove track without removeItems when items still reference it
    const orphanTrack = manager.execute({
      type: 'remove-track',
      trackId: 'track-v1',
    });
    expect(orphanTrack.ok).toBe(false);
    if (!orphanTrack.ok) {
      expect(orphanTrack.error.code).toBe('INVALID_TRACK_REF');
    }

    // Missing item / marker / track lookups
    const missingItemUpdate = manager.execute({
      type: 'update-item',
      itemId: 'nope',
      patch: { name: 'X' },
    });
    expect(missingItemUpdate.ok).toBe(false);
    if (!missingItemUpdate.ok) expect(missingItemUpdate.error.code).toBe('ITEM_NOT_FOUND');

    const missingItemMove = manager.execute({
      type: 'move-item',
      itemId: 'nope',
      startFrame: 10,
    });
    expect(missingItemMove.ok).toBe(false);
    if (!missingItemMove.ok) expect(missingItemMove.error.code).toBe('ITEM_NOT_FOUND');

    const missingItemRemove = manager.execute({
      type: 'remove-item',
      itemId: 'nope',
    });
    expect(missingItemRemove.ok).toBe(false);
    if (!missingItemRemove.ok) expect(missingItemRemove.error.code).toBe('ITEM_NOT_FOUND');

    const missingMarkerRemove = manager.execute({
      type: 'remove-marker',
      markerId: 'nope',
    });
    expect(missingMarkerRemove.ok).toBe(false);
    if (!missingMarkerRemove.ok) expect(missingMarkerRemove.error.code).toBe('MARKER_NOT_FOUND');

    const missingTrackRemove = manager.execute({
      type: 'remove-track',
      trackId: 'nope',
    });
    expect(missingTrackRemove.ok).toBe(false);
    if (!missingTrackRemove.ok) expect(missingTrackRemove.error.code).toBe('TRACK_NOT_FOUND');

    expect(manager.getRevision()).toBe(0);
    expect(manager.getState()).toEqual(beforeState);
    expect(manager.canUndo()).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('restores exact state on undo/redo with monotonically increasing revision and clears redo on new branch', () => {
    const manager = createTimelineCommandManager();
    const events: string[] = [];
    const unsubscribe = manager.subscribe((event) => {
      events.push(`${event.command.type}:${event.origin}@${event.revision}`);
    });

    manager.execute(
      {
        type: 'add-track',
        track: { id: 't1', name: 'V1', kind: 'video', order: 0 },
      },
      'ui',
    );
    const afterTrack = manager.getState();

    manager.execute(
      {
        type: 'add-item',
        item: {
          id: 'i1',
          trackId: 't1',
          type: 'video',
          name: 'Clip',
          timing: { startFrame: 0, durationInFrames: 45 },
        },
      },
      'agent',
    );
    const afterItem = manager.getState();

    expect(manager.canUndo()).toBe(true);
    expect(manager.canRedo()).toBe(false);
    expect(manager.getRevision()).toBe(2);

    const undone = manager.undo('ui');
    expect(undone.ok).toBe(true);
    expect(undone.revision).toBe(3);
    expect(manager.canRedo()).toBe(true);
    expect(manager.getState()).toEqual({ ...afterTrack, revision: 3 });

    const redone = manager.redo('agent');
    expect(redone.ok).toBe(true);
    expect(redone.revision).toBe(4);
    expect(manager.canRedo()).toBe(false);
    expect(manager.getState()).toEqual({ ...afterItem, revision: 4 });

    // Undo and execute a new command -> clears redo stack
    manager.undo('ui');
    expect(manager.canRedo()).toBe(true);
    manager.execute(
      { type: 'add-marker', marker: { id: 'm1', frame: 10, label: 'Start' } },
      'ui',
    );
    expect(manager.canRedo()).toBe(false);

    // Undo all the way back to empty
    manager.undo();
    manager.undo();
    expect(manager.canUndo()).toBe(false);
    expect(manager.getState().tracks).toEqual([]);

    const emptyUndo = manager.undo();
    expect(emptyUndo.ok).toBe(false);
    if (!emptyUndo.ok) expect(emptyUndo.error.code).toBe('NOTHING_TO_UNDO');

    // Redo to end, then test NOTHING_TO_REDO
    manager.redo();
    manager.redo();
    const emptyRedo = manager.redo();
    expect(emptyRedo.ok).toBe(false);
    if (!emptyRedo.ok) expect(emptyRedo.error.code).toBe('NOTHING_TO_REDO');

    unsubscribe();
    manager.execute({ type: 'set-selection', selection: { itemIds: [], trackIds: ['t1'] } });
    expect(events).toEqual([
      'add-track:ui@1',
      'add-item:agent@2',
      'undo:ui@3',
      'redo:agent@4',
      'undo:ui@5',
      'add-marker:ui@6',
      'undo:ui@7',
      'undo:ui@8',
      'redo:ui@9',
      'redo:ui@10',
    ]);
  });

  it('caps undo history at maxHistory', () => {
    const manager = createTimelineCommandManager(undefined, { maxHistory: 2 });
    manager.execute({
      type: 'add-track',
      track: { id: 't1', name: 'V1', kind: 'video', order: 0 },
    });
    manager.execute({
      type: 'add-track',
      track: { id: 't2', name: 'V2', kind: 'video', order: 1 },
    });
    manager.execute({
      type: 'add-track',
      track: { id: 't3', name: 'V3', kind: 'video', order: 2 },
    });

    const history = manager.getHistory();
    expect(history.undo).toHaveLength(2);
    expect(manager.undo().ok).toBe(true);
    expect(manager.undo().ok).toBe(true);
    expect(manager.undo().ok).toBe(false);
    expect(manager.getState().tracks.map((t) => t.id)).toEqual(['t1']);
  });

  it('creates, updates, moves, and removes named timing events with transcript anchors', () => {
    const manager = createTimelineCommandManager(createTimelineState({ durationInFrames: 30 }));

    const added = manager.execute({
      type: 'add-event',
      event: {
        id: 'hook',
        frame: 30,
        label: 'Hook',
        kind: 'event',
        source: 'transcript',
        durationInFrames: 15,
        anchor: { cueId: 'cue-2', wordIndex: 4 },
      },
    }, 'agent');
    expect(added.ok).toBe(true);
    if (added.ok) {
      expect(added.state.markers[0]).toMatchObject({
        id: 'hook',
        kind: 'event',
        source: 'transcript',
        anchor: { cueId: 'cue-2', wordIndex: 4 },
      });
      expect(added.state.durationInFrames).toBe(45);
    }

    const updated = manager.execute({
      type: 'update-marker',
      markerId: 'hook',
      patch: { label: 'Reveal', anchor: { cueId: 'cue-3' } },
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) expect(updated.state.markers[0]).toMatchObject({ label: 'Reveal', anchor: { cueId: 'cue-3' } });

    const moved = manager.execute({ type: 'move-marker', markerId: 'hook', frame: 60 });
    expect(moved.ok).toBe(true);
    if (moved.ok) {
      expect(moved.state.markers[0]?.frame).toBe(60);
      expect(moved.state.durationInFrames).toBe(75);
    }

    const removed = manager.execute({ type: 'remove-marker', markerId: 'hook' });
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.state.markers).toEqual([]);
  });

  it('rejects invalid named events without mutating state', () => {
    const manager = createTimelineCommandManager(createTimelineState());
    const result = manager.execute({
      type: 'add-event',
      event: { id: 'bad', frame: -1, label: '', kind: 'event', anchor: { wordIndex: -1 } },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_MARKER');
    expect(manager.getRevision()).toBe(0);
    expect(manager.getState().markers).toEqual([]);
  });
});

it('does not create revisions or history entries for repeated timeline values', () => {
  const manager = createTimelineCommandManager(createTimelineState({
    tracks: [{ id: 'track', name: 'Track', kind: 'video', order: 0 }],
    items: [{
      id: 'clip', trackId: 'track', type: 'video', name: 'Clip',
      timing: { startFrame: 10, durationInFrames: 20 },
    }],
    selection: { itemIds: ['clip'], trackIds: ['track'], markerIds: [] },
  }));

  const initialRevision = manager.getRevision();
  const moved = manager.execute({ type: 'move-item', itemId: 'clip', trackId: 'track', startFrame: 10 });
  expect(moved.ok).toBe(true);
  expect(manager.getRevision()).toBe(initialRevision);
  expect(manager.canUndo()).toBe(false);

  const selected = manager.execute({
    type: 'set-selection',
    selection: { itemIds: ['clip'], trackIds: ['track'], markerIds: [] },
  });
  expect(selected.ok).toBe(true);
  expect(manager.getRevision()).toBe(initialRevision);
  expect(manager.canUndo()).toBe(false);
});
