/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const TIMELINE_STATE_VERSION = 1 as const;

export type TimelineTimebase = {
  fpsNum: number;
  fpsDen: number;
};

export type TimelineTiming = {
  startFrame: number;
  durationInFrames: number;
  sourceInFrame?: number;
  sourceOutFrame?: number;
};

export type TimelineTransform = {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
  anchorX?: number;
  anchorY?: number;
};

export type TimelineEffect = {
  id: string;
  type: string;
  enabled: boolean;
  params: Record<string, unknown>;
};

export type TimelineAssetKind =
  | 'video'
  | 'audio'
  | 'image'
  | 'caption'
  | 'composition'
  | 'other';

export type TimelineAssetRef = {
  assetId: string;
  kind: TimelineAssetKind;
  sourcePath?: string;
};

export type TimelineItem = {
  id: string;
  trackId: string;
  type: string;
  name: string;
  timing: TimelineTiming;
  assetRef?: TimelineAssetRef | null;
  transform?: TimelineTransform;
  effects?: TimelineEffect[];
  muted?: boolean;
  locked?: boolean;
  props?: Record<string, unknown>;
};

export type TimelineTrackKind = 'video' | 'audio' | 'overlay' | 'caption' | 'other';

export type TimelineTrack = {
  id: string;
  name: string;
  kind: TimelineTrackKind;
  order: number;
  muted?: boolean;
  locked?: boolean;
  hidden?: boolean;
};

export type TimelineMarker = {
  id: string;
  frame: number;
  label: string;
  color?: string;
  durationInFrames?: number;
  /** A plain marker is a navigation point. Events are named timing anchors. */
  kind?: TimelineMarkerKind;
  /** Where the marker came from, useful when agents reconcile edits. */
  source?: TimelineMarkerSource;
  /** Optional link back to a transcript, screenplay scene, or other source cue. */
  anchor?: TimelineMarkerAnchor;
};

export type TimelineMarkerKind = 'marker' | 'event';

export type TimelineMarkerSource = 'manual' | 'agent' | 'transcript' | 'screenplay';

export type TimelineMarkerAnchor = {
  cueId?: string;
  sceneId?: string;
  wordIndex?: number;
};

/** A named timeline event that can be used as an animation timing anchor. */
export type TimelineEvent = TimelineMarker & { kind: 'event' };

export type TimelineSelection = {
  itemIds: string[];
  trackIds: string[];
  markerIds?: string[];
};

export type TimelineState = {
  version: typeof TIMELINE_STATE_VERSION;
  revision: number;
  timebase: TimelineTimebase;
  durationInFrames: number;
  tracks: TimelineTrack[];
  items: TimelineItem[];
  markers: TimelineMarker[];
  selection: TimelineSelection;
};

export type TimelineDiagnosticCode =
  | 'INVALID_TRACK_REF'
  | 'INVALID_ASSET_REF'
  | 'INVALID_SELECTION_REF'
  | 'ITEM_OVERLAP'
  | 'INVALID_TIMING'
  | 'INVALID_MARKER'
  | 'DUPLICATE_ID'
  | 'INVALID_TIMEBASE';

export type TimelineDiagnostic = {
  code: TimelineDiagnosticCode;
  severity: 'error' | 'warning';
  message: string;
  remediation: string;
  trackId?: string;
  itemId?: string;
  relatedItemId?: string;
  assetId?: string;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Creates a normalized `TimelineState` v1 with integer frames and rational timebase. */
export function createTimelineState(input: Partial<TimelineState> = {}): TimelineState {
  return {
    version: TIMELINE_STATE_VERSION,
    revision: input.revision ?? 0,
    timebase: input.timebase
      ? { fpsNum: input.timebase.fpsNum, fpsDen: input.timebase.fpsDen }
      : { fpsNum: 30, fpsDen: 1 },
    durationInFrames: input.durationInFrames ?? 0,
    tracks: (input.tracks ?? []).map((track) => ({ ...track })),
    items: (input.items ?? []).map((item) => ({
      ...item,
      timing: { ...item.timing },
      ...(item.assetRef !== undefined
        ? { assetRef: item.assetRef ? { ...item.assetRef } : null }
        : {}),
      ...(item.transform ? { transform: { ...item.transform } } : {}),
      ...(item.effects
        ? { effects: item.effects.map((e) => ({ ...e, params: { ...e.params } })) }
        : {}),
      ...(item.props ? { props: { ...item.props } } : {}),
    })),
    markers: (input.markers ?? []).map((marker) => ({
      ...marker,
      ...(marker.anchor ? { anchor: { ...marker.anchor } } : {}),
    })),
    selection: {
      itemIds: [...(input.selection?.itemIds ?? [])],
      trackIds: [...(input.selection?.trackIds ?? [])],
      markerIds: [...(input.selection?.markerIds ?? [])],
    },
  };
}

/** Validates timebase, IDs, timing, track/asset/selection references, and track overlaps. */
export function validateTimelineState(
  state: TimelineState,
  knownAssetIds?: ReadonlySet<string>,
): { ok: boolean; diagnostics: TimelineDiagnostic[] } {
  const diagnostics: TimelineDiagnostic[] = [];

  if (!isPositiveInt(state.timebase?.fpsNum) || !isPositiveInt(state.timebase?.fpsDen)) {
    diagnostics.push({
      code: 'INVALID_TIMEBASE',
      severity: 'error',
      message: `Invalid rational timebase ${state.timebase?.fpsNum}/${state.timebase?.fpsDen}`,
      remediation: 'Use positive integers for timebase.fpsNum and timebase.fpsDen.',
    });
  }

  if (!isNonNegativeInt(state.durationInFrames)) {
    diagnostics.push({
      code: 'INVALID_TIMING',
      severity: 'error',
      message: `Timeline durationInFrames must be a non-negative integer, got ${state.durationInFrames}`,
      remediation: 'Set durationInFrames to a non-negative integer frame count.',
    });
  }

  const trackIds = new Set<string>();
  for (const track of state.tracks) {
    if (trackIds.has(track.id)) {
      diagnostics.push({
        code: 'DUPLICATE_ID',
        severity: 'error',
        trackId: track.id,
        message: `Duplicate track id "${track.id}"`,
        remediation: 'Ensure every track has a unique id.',
      });
    } else {
      trackIds.add(track.id);
    }
  }

  const itemIds = new Set<string>();
  const itemsByTrack = new Map<string, Array<{ id: string; start: number; end: number }>>();

  for (const item of state.items) {
    if (itemIds.has(item.id)) {
      diagnostics.push({
        code: 'DUPLICATE_ID',
        severity: 'error',
        itemId: item.id,
        trackId: item.trackId,
        message: `Duplicate item id "${item.id}"`,
        remediation: 'Ensure every timeline item has a unique id.',
      });
    } else {
      itemIds.add(item.id);
    }

    if (!trackIds.has(item.trackId)) {
      diagnostics.push({
        code: 'INVALID_TRACK_REF',
        severity: 'error',
        itemId: item.id,
        trackId: item.trackId,
        message: `Item "${item.id}" references missing track "${item.trackId}"`,
        remediation: 'Move the item to an existing track or create the missing track.',
      });
    }

    const timing = item.timing;
    const validRange =
      isNonNegativeInt(timing?.startFrame) && isPositiveInt(timing?.durationInFrames);
    const validSourceIn =
      timing?.sourceInFrame === undefined || isNonNegativeInt(timing.sourceInFrame);
    const validSourceOut =
      timing?.sourceOutFrame === undefined
      || (isPositiveInt(timing.sourceOutFrame)
        && (timing.sourceInFrame === undefined || timing.sourceOutFrame > timing.sourceInFrame));

    if (!validRange || !validSourceIn || !validSourceOut) {
      diagnostics.push({
        code: 'INVALID_TIMING',
        severity: 'error',
        itemId: item.id,
        trackId: item.trackId,
        message: `Item "${item.id}" has invalid integer frame timing`,
        remediation:
          'Use non-negative integer startFrame/sourceInFrame and positive integer durationInFrames.',
      });
    } else if (trackIds.has(item.trackId)) {
      const list = itemsByTrack.get(item.trackId) ?? [];
      list.push({
        id: item.id,
        start: timing.startFrame,
        end: timing.startFrame + timing.durationInFrames,
      });
      itemsByTrack.set(item.trackId, list);
    }

    if (item.assetRef) {
      const assetId = item.assetRef.assetId;
      if (typeof assetId !== 'string' || assetId.trim().length === 0) {
        diagnostics.push({
          code: 'INVALID_ASSET_REF',
          severity: 'error',
          itemId: item.id,
          trackId: item.trackId,
          message: `Item "${item.id}" has an empty assetRef.assetId`,
          remediation: 'Provide a valid non-empty assetId from assets.yml.',
        });
      } else if (knownAssetIds && !knownAssetIds.has(assetId)) {
        diagnostics.push({
          code: 'INVALID_ASSET_REF',
          severity: 'error',
          itemId: item.id,
          trackId: item.trackId,
          assetId,
          message: `Item "${item.id}" references unknown asset "${assetId}"`,
          remediation: 'Import the missing asset into the project library or update assetRef.',
        });
      }
    }
  }

  for (const [trackId, trackItems] of itemsByTrack.entries()) {
    const sorted = [...trackItems].sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const curr = sorted[i]!;
      if (curr.start < prev.end) {
        diagnostics.push({
          code: 'ITEM_OVERLAP',
          severity: 'error',
          trackId,
          itemId: curr.id,
          relatedItemId: prev.id,
          message: `Items "${prev.id}" and "${curr.id}" overlap on track "${trackId}"`,
          remediation: 'Trim or move one of the overlapping items, or place it on another track.',
        });
      }
    }
  }

  const markerIds = new Set<string>();
  for (const marker of state.markers) {
    if (typeof marker.id !== 'string' || marker.id.trim().length === 0) {
      diagnostics.push({
        code: 'DUPLICATE_ID',
        severity: 'error',
        message: 'Marker id must be a non-empty string',
        remediation: 'Give every marker a unique non-empty id.',
      });
    }
    if (markerIds.has(marker.id)) {
      diagnostics.push({
        code: 'DUPLICATE_ID',
        severity: 'error',
        message: `Duplicate marker id "${marker.id}"`,
        remediation: 'Ensure every marker has a unique id.',
      });
    } else {
      markerIds.add(marker.id);
    }

    if (typeof marker.label !== 'string' || marker.label.trim().length === 0) {
      diagnostics.push({
        code: 'INVALID_MARKER',
        severity: 'error',
        message: `Marker "${marker.id}" must have a non-empty label`,
        remediation: 'Provide a readable label for the marker or event.',
      });
    }

    if (marker.kind !== undefined && marker.kind !== 'marker' && marker.kind !== 'event') {
      diagnostics.push({
        code: 'INVALID_MARKER',
        severity: 'error',
        message: `Marker "${marker.id}" has an invalid kind`,
        remediation: 'Use kind "marker" or "event".',
      });
    }

    if (
      marker.source !== undefined
      && !['manual', 'agent', 'transcript', 'screenplay'].includes(marker.source)
    ) {
      diagnostics.push({
        code: 'INVALID_MARKER',
        severity: 'error',
        message: `Marker "${marker.id}" has an invalid source`,
        remediation: 'Use manual, agent, transcript, or screenplay as the marker source.',
      });
    }

    if (marker.anchor !== undefined) {
      if (!isPlainObject(marker.anchor)) {
        diagnostics.push({
          code: 'INVALID_MARKER',
          severity: 'error',
          message: `Marker "${marker.id}" has an invalid anchor`,
          remediation: 'Use an anchor object with optional cueId, sceneId, and wordIndex.',
        });
      } else if (
        marker.anchor.wordIndex !== undefined
        && (!Number.isSafeInteger(marker.anchor.wordIndex) || marker.anchor.wordIndex < 0)
      ) {
        diagnostics.push({
          code: 'INVALID_MARKER',
          severity: 'error',
          message: `Marker "${marker.id}" has an invalid anchor wordIndex`,
          remediation: 'Use a non-negative integer wordIndex.',
        });
      }
    }

    if (
      !isNonNegativeInt(marker.frame)
      || (marker.durationInFrames !== undefined && !isPositiveInt(marker.durationInFrames))
    ) {
      diagnostics.push({
        code: 'INVALID_TIMING',
        severity: 'error',
        message: `Marker "${marker.id}" has invalid frame timing`,
        remediation: 'Use a non-negative integer frame for markers.',
      });
    }
  }

  for (const selectedItemId of state.selection.itemIds) {
    if (!itemIds.has(selectedItemId)) {
      diagnostics.push({
        code: 'INVALID_SELECTION_REF',
        severity: 'error',
        itemId: selectedItemId,
        message: `Selection references missing item "${selectedItemId}"`,
        remediation: 'Remove stale item ids from timeline selection.',
      });
    }
  }

  for (const selectedTrackId of state.selection.trackIds) {
    if (!trackIds.has(selectedTrackId)) {
      diagnostics.push({
        code: 'INVALID_SELECTION_REF',
        severity: 'error',
        trackId: selectedTrackId,
        message: `Selection references missing track "${selectedTrackId}"`,
        remediation: 'Remove stale track ids from timeline selection.',
      });
    }
  }

  for (const selectedMarkerId of state.selection.markerIds ?? []) {
    if (!markerIds.has(selectedMarkerId)) {
      diagnostics.push({
        code: 'INVALID_SELECTION_REF',
        severity: 'error',
        message: `Selection references missing marker "${selectedMarkerId}"`,
        remediation: 'Remove stale marker ids from timeline selection.',
      });
    }
  }

  return {
    ok: diagnostics.every((d) => d.severity !== 'error'),
    diagnostics,
  };
}

/** Serializes a `TimelineState` to JSON without losing integer frame or rational timebase precision. */
export function serializeTimelineState(state: TimelineState): string {
  return JSON.stringify(state);
}

/** Restores and validates the structural shape of a serialized `TimelineState` v1. */
export function restoreTimelineState(serialized: string): TimelineState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch (error) {
    throw new Error(
      `Invalid timeline JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!isPlainObject(parsed)) {
    throw new Error('Invalid timeline state: root must be a plain object');
  }
  if (parsed.version !== TIMELINE_STATE_VERSION) {
    throw new Error(`Unsupported timeline state version: ${String(parsed.version)}`);
  }
  if (!isNonNegativeInt(parsed.revision)) {
    throw new Error('Invalid timeline state: revision must be a non-negative integer');
  }
  if (!isPlainObject(parsed.timebase) || !isPositiveInt(parsed.timebase.fpsNum) || !isPositiveInt(parsed.timebase.fpsDen)) {
    throw new Error('Invalid timeline state: timebase must have positive integer fpsNum and fpsDen');
  }
  if (!isNonNegativeInt(parsed.durationInFrames)) {
    throw new Error('Invalid timeline state: durationInFrames must be a non-negative integer');
  }
  if (!Array.isArray(parsed.tracks) || !Array.isArray(parsed.items) || !Array.isArray(parsed.markers)) {
    throw new Error('Invalid timeline state: tracks, items, and markers must be arrays');
  }
  if (
    !isPlainObject(parsed.selection)
    || !Array.isArray(parsed.selection.itemIds)
    || !Array.isArray(parsed.selection.trackIds)
    || (parsed.selection.markerIds !== undefined && !Array.isArray(parsed.selection.markerIds))
  ) {
    throw new Error('Invalid timeline state: selection must contain itemIds and trackIds arrays');
  }

  return createTimelineState(parsed as unknown as Partial<TimelineState>);
}
