/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  createTimelineState,
  validateTimelineState,
  type TimelineItem,
  type TimelineMarker,
  type TimelineSelection,
  type TimelineState,
  type TimelineTrack,
} from './state';

export type CommandOrigin = 'ui' | 'agent' | 'system';

export type TimelineCommandInput =
  | { type: 'add-track'; track: TimelineTrack }
  | { type: 'remove-track'; trackId: string; removeItems?: boolean }
  | { type: 'add-item'; item: TimelineItem }
  | { type: 'update-item'; itemId: string; patch: Partial<Omit<TimelineItem, 'id'>> }
  | { type: 'move-item'; itemId: string; trackId?: string; startFrame: number }
  | { type: 'remove-item'; itemId: string }
  | { type: 'set-selection'; selection: TimelineSelection }
  | { type: 'add-marker'; marker: TimelineMarker }
  | { type: 'remove-marker'; markerId: string };

export type TimelineHistoryCommand = TimelineCommandInput | { type: 'undo' } | { type: 'redo' };

export type TimelineCommandError = {
  code: string;
  message: string;
  details?: unknown;
};

export type TimelineCommandResult =
  | {
      ok: true;
      command: TimelineHistoryCommand;
      origin: CommandOrigin;
      revision: number;
      state: TimelineState;
    }
  | {
      ok: false;
      command: TimelineHistoryCommand;
      origin: CommandOrigin;
      revision: number;
      error: TimelineCommandError;
    };

export type TimelineHistoryEntry = {
  command: TimelineCommandInput;
  origin: CommandOrigin;
  before: TimelineState;
  after: TimelineState;
};

export type TimelineCommandListener = (event: Extract<TimelineCommandResult, { ok: true }>) => void;

export type TimelineCommandManagerOptions = {
  maxHistory?: number;
  knownAssetIds?: () => ReadonlySet<string> | undefined;
};

export type TimelineCommandManager = {
  getState(): TimelineState;
  getRevision(): number;
  execute(command: TimelineCommandInput, origin?: CommandOrigin): TimelineCommandResult;
  undo(origin?: CommandOrigin): TimelineCommandResult;
  redo(origin?: CommandOrigin): TimelineCommandResult;
  canUndo(): boolean;
  canRedo(): boolean;
  getHistory(): {
    undo: readonly TimelineHistoryEntry[];
    redo: readonly TimelineHistoryEntry[];
  };
  subscribe(listener: TimelineCommandListener): () => void;
};

function expandDurationIfValid(base: TimelineState, startFrame: number, durationInFrames: number): void {
  if (
    Number.isSafeInteger(startFrame)
    && startFrame >= 0
    && Number.isSafeInteger(durationInFrames)
    && durationInFrames > 0
  ) {
    base.durationInFrames = Math.max(base.durationInFrames, startFrame + durationInFrames);
  }
}

function applyCommand(
  state: TimelineState,
  command: TimelineCommandInput,
): { ok: true; next: TimelineState } | { ok: false; error: TimelineCommandError } {
  const base = createTimelineState(state);

  switch (command.type) {
    case 'add-track': {
      base.tracks.push({ ...command.track });
      return { ok: true, next: base };
    }
    case 'remove-track': {
      const exists = base.tracks.some((track) => track.id === command.trackId);
      if (!exists) {
        return {
          ok: false,
          error: {
            code: 'TRACK_NOT_FOUND',
            message: `Track "${command.trackId}" does not exist.`,
          },
        };
      }
      base.tracks = base.tracks.filter((track) => track.id !== command.trackId);
      base.selection.trackIds = base.selection.trackIds.filter((id) => id !== command.trackId);
      if (command.removeItems) {
        const removedItemIds = new Set(
          base.items.filter((item) => item.trackId === command.trackId).map((item) => item.id),
        );
        base.items = base.items.filter((item) => item.trackId !== command.trackId);
        base.selection.itemIds = base.selection.itemIds.filter((id) => !removedItemIds.has(id));
      }
      return { ok: true, next: base };
    }
    case 'add-item': {
      const item: TimelineItem = {
        ...command.item,
        timing: { ...command.item.timing },
        ...(command.item.assetRef !== undefined
          ? { assetRef: command.item.assetRef ? { ...command.item.assetRef } : null }
          : {}),
        ...(command.item.transform ? { transform: { ...command.item.transform } } : {}),
        ...(command.item.effects
          ? { effects: command.item.effects.map((e) => ({ ...e, params: { ...e.params } })) }
          : {}),
        ...(command.item.props ? { props: { ...command.item.props } } : {}),
      };
      base.items.push(item);
      expandDurationIfValid(base, item.timing.startFrame, item.timing.durationInFrames);
      return { ok: true, next: base };
    }
    case 'update-item': {
      const index = base.items.findIndex((item) => item.id === command.itemId);
      if (index === -1) {
        return {
          ok: false,
          error: {
            code: 'ITEM_NOT_FOUND',
            message: `Item "${command.itemId}" does not exist.`,
          },
        };
      }
      const existing = base.items[index]!;
      const patch = command.patch;
      const updatedTiming = patch.timing
        ? { ...existing.timing, ...patch.timing }
        : { ...existing.timing };
      const updated: TimelineItem = {
        ...existing,
        ...patch,
        id: existing.id,
        timing: updatedTiming,
        ...(patch.assetRef !== undefined
          ? { assetRef: patch.assetRef ? { ...patch.assetRef } : null }
          : existing.assetRef !== undefined
            ? { assetRef: existing.assetRef ? { ...existing.assetRef } : null }
            : {}),
        ...(patch.transform !== undefined
          ? { transform: patch.transform ? { ...patch.transform } : undefined }
          : existing.transform
            ? { transform: { ...existing.transform } }
            : {}),
        ...(patch.effects !== undefined
          ? { effects: patch.effects?.map((e) => ({ ...e, params: { ...e.params } })) }
          : existing.effects
            ? { effects: existing.effects.map((e) => ({ ...e, params: { ...e.params } })) }
            : {}),
        ...(patch.props !== undefined
          ? { props: patch.props ? { ...(existing.props ?? {}), ...patch.props } : undefined }
          : existing.props
            ? { props: { ...existing.props } }
            : {}),
      };
      base.items[index] = updated;
      expandDurationIfValid(base, updated.timing.startFrame, updated.timing.durationInFrames);
      return { ok: true, next: base };
    }
    case 'move-item': {
      const index = base.items.findIndex((item) => item.id === command.itemId);
      if (index === -1) {
        return {
          ok: false,
          error: {
            code: 'ITEM_NOT_FOUND',
            message: `Item "${command.itemId}" does not exist.`,
          },
        };
      }
      const existing = base.items[index]!;
      const updated: TimelineItem = {
        ...existing,
        trackId: command.trackId ?? existing.trackId,
        timing: {
          ...existing.timing,
          startFrame: command.startFrame,
        },
      };
      base.items[index] = updated;
      expandDurationIfValid(base, updated.timing.startFrame, updated.timing.durationInFrames);
      return { ok: true, next: base };
    }
    case 'remove-item': {
      const exists = base.items.some((item) => item.id === command.itemId);
      if (!exists) {
        return {
          ok: false,
          error: {
            code: 'ITEM_NOT_FOUND',
            message: `Item "${command.itemId}" does not exist.`,
          },
        };
      }
      base.items = base.items.filter((item) => item.id !== command.itemId);
      base.selection.itemIds = base.selection.itemIds.filter((id) => id !== command.itemId);
      return { ok: true, next: base };
    }
    case 'set-selection': {
      base.selection = {
        itemIds: [...command.selection.itemIds],
        trackIds: [...command.selection.trackIds],
        markerIds: [...(command.selection.markerIds ?? [])],
      };
      return { ok: true, next: base };
    }
    case 'add-marker': {
      base.markers.push({ ...command.marker });
      return { ok: true, next: base };
    }
    case 'remove-marker': {
      const exists = base.markers.some((marker) => marker.id === command.markerId);
      if (!exists) {
        return {
          ok: false,
          error: {
            code: 'MARKER_NOT_FOUND',
            message: `Marker "${command.markerId}" does not exist.`,
          },
        };
      }
      base.markers = base.markers.filter((marker) => marker.id !== command.markerId);
      base.selection.markerIds = (base.selection.markerIds ?? []).filter(
        (id) => id !== command.markerId,
      );
      return { ok: true, next: base };
    }
  }
}

/** Creates a validated, undo/redo-capable timeline command manager shared by UI and agent callers. */
export function createTimelineCommandManager(
  initialState?: TimelineState,
  options?: TimelineCommandManagerOptions,
): TimelineCommandManager {
  let currentState = createTimelineState(initialState);
  const maxHistory = Math.max(1, options?.maxHistory ?? 100);
  const undoStack: TimelineHistoryEntry[] = [];
  const redoStack: TimelineHistoryEntry[] = [];
  const listeners = new Set<TimelineCommandListener>();

  function notify(event: Extract<TimelineCommandResult, { ok: true }>): void {
    for (const listener of listeners) {
      listener(event);
    }
  }

  function cloneHistoryEntry(entry: TimelineHistoryEntry): TimelineHistoryEntry {
    return {
      command: entry.command,
      origin: entry.origin,
      before: createTimelineState(entry.before),
      after: createTimelineState(entry.after),
    };
  }

  return {
    getState() {
      return createTimelineState(currentState);
    },

    getRevision() {
      return currentState.revision;
    },

    execute(command, origin = 'ui') {
      const applied = applyCommand(currentState, command);
      if (!applied.ok) {
        return {
          ok: false,
          command,
          origin,
          revision: currentState.revision,
          error: applied.error,
        };
      }

      const validation = validateTimelineState(applied.next, options?.knownAssetIds?.());
      if (!validation.ok) {
        const first = validation.diagnostics[0]!;
        return {
          ok: false,
          command,
          origin,
          revision: currentState.revision,
          error: {
            code: first.code,
            message: first.message,
            details: validation.diagnostics,
          },
        };
      }

      const nextRevision = currentState.revision + 1;
      const committed = createTimelineState({
        ...applied.next,
        revision: nextRevision,
      });

      undoStack.push({
        command,
        origin,
        before: createTimelineState(currentState),
        after: createTimelineState(committed),
      });
      if (undoStack.length > maxHistory) {
        undoStack.shift();
      }
      redoStack.length = 0;

      currentState = committed;
      const result: Extract<TimelineCommandResult, { ok: true }> = {
        ok: true,
        command,
        origin,
        revision: nextRevision,
        state: createTimelineState(committed),
      };
      notify(result);
      return result;
    },

    undo(origin = 'ui') {
      const entry = undoStack.pop();
      if (!entry) {
        return {
          ok: false,
          command: { type: 'undo' },
          origin,
          revision: currentState.revision,
          error: {
            code: 'NOTHING_TO_UNDO',
            message: 'No timeline commands available to undo.',
          },
        };
      }

      redoStack.push(entry);
      const nextRevision = currentState.revision + 1;
      currentState = createTimelineState({
        ...entry.before,
        revision: nextRevision,
      });

      const result: Extract<TimelineCommandResult, { ok: true }> = {
        ok: true,
        command: { type: 'undo' },
        origin,
        revision: nextRevision,
        state: createTimelineState(currentState),
      };
      notify(result);
      return result;
    },

    redo(origin = 'ui') {
      const entry = redoStack.pop();
      if (!entry) {
        return {
          ok: false,
          command: { type: 'redo' },
          origin,
          revision: currentState.revision,
          error: {
            code: 'NOTHING_TO_REDO',
            message: 'No timeline commands available to redo.',
          },
        };
      }

      undoStack.push(entry);
      const nextRevision = currentState.revision + 1;
      currentState = createTimelineState({
        ...entry.after,
        revision: nextRevision,
      });

      const result: Extract<TimelineCommandResult, { ok: true }> = {
        ok: true,
        command: { type: 'redo' },
        origin,
        revision: nextRevision,
        state: createTimelineState(currentState),
      };
      notify(result);
      return result;
    },

    canUndo() {
      return undoStack.length > 0;
    },

    canRedo() {
      return redoStack.length > 0;
    },

    getHistory() {
      return {
        undo: undoStack.map(cloneHistoryEntry),
        redo: redoStack.map(cloneHistoryEntry),
      };
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
