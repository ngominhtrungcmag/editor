/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  assertNoCredentialsInPayload,
  type SyncedProjectPayload,
  type SyncedSettingsPayload,
} from "./payload";

export type SyncQueueItemStatus =
  | "queued"
  | "syncing"
  | "synced"
  | "retry_scheduled"
  | "conflict"
  | "failed";

export type SyncConflictPolicy = "manual" | "keep-local" | "keep-remote" | "fork-copy";

export type SyncPayload = SyncedSettingsPayload | SyncedProjectPayload;

export type SyncConflictRecord = {
  itemId: string;
  projectId?: string;
  localRevision: number;
  remoteRevision: number;
  conflictingPaths: string[];
  policy: SyncConflictPolicy;
  resolved: boolean;
};

export type SyncQueueItem = {
  id: string;
  kind: "settings" | "project";
  projectId?: string;
  payload: SyncPayload;
  status: SyncQueueItemStatus;
  attempts: number;
  maxRetries: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
  conflict?: SyncConflictRecord;
  resolvedPolicy?: Exclude<SyncConflictPolicy, "manual">;
};

export type SyncTransportResult =
  | { ok: true; syncedRevision?: number }
  | {
      ok: false;
      kind: "conflict";
      remoteRevision: number;
      conflictingPaths: string[];
      message?: string;
    }
  | { ok: false; kind: "transient" | "fatal"; message: string };

export type OfflineSyncQueueOptions = {
  maxRetries?: number;
  isOnline: () => boolean;
  transport: (item: SyncQueueItem) => Promise<SyncTransportResult>;
  now?: () => string;
};

export type OfflineSyncSnapshot = {
  online: boolean;
  items: SyncQueueItem[];
  conflicts: SyncConflictRecord[];
  pendingCount: number;
};

const VALID_EXPLICIT_POLICIES = new Set<Exclude<SyncConflictPolicy, "manual">>([
  "keep-local",
  "keep-remote",
  "fork-copy",
]);

function cloneItem(item: SyncQueueItem): SyncQueueItem {
  return structuredClone(item);
}

/**
 * Creates a non-blocking offline sync queue with bounded retries and explicit
 * conflict resolution (default `'manual'`, never auto-overwriting source).
 */
export function createOfflineSyncQueue(options: OfflineSyncQueueOptions) {
  const maxRetries = Math.max(1, options.maxRetries ?? 3);
  const now = options.now ?? (() => new Date().toISOString());
  const items: SyncQueueItem[] = [];
  let nextSeq = 1;

  function getSnapshot(): OfflineSyncSnapshot {
    const conflicts: SyncConflictRecord[] = [];
    let pendingCount = 0;

    for (const item of items) {
      if (item.status === "queued" || item.status === "retry_scheduled" || item.status === "syncing") {
        pendingCount += 1;
      }
      if (item.conflict && !item.conflict.resolved) {
        conflicts.push(structuredClone(item.conflict));
      }
    }

    return {
      online: options.isOnline(),
      items: items.map(cloneItem),
      conflicts,
      pendingCount,
    };
  }

  return {
    enqueue(payload: SyncPayload): SyncQueueItem {
      assertNoCredentialsInPayload(payload);

      const timestamp = now();
      const isProject = "projectId" in payload;
      const item: SyncQueueItem = {
        id: `sync-${nextSeq++}`,
        kind: isProject ? "project" : "settings",
        ...(isProject ? { projectId: payload.projectId } : {}),
        payload: structuredClone(payload),
        status: "queued",
        attempts: 0,
        maxRetries,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      items.push(item);
      return cloneItem(item);
    },

    async flush(): Promise<OfflineSyncSnapshot> {
      if (!options.isOnline()) {
        return getSnapshot();
      }

      for (const item of items) {
        if (!options.isOnline()) break;
        if (item.status !== "queued" && item.status !== "retry_scheduled") continue;

        item.status = "syncing";
        item.attempts += 1;
        item.updatedAt = now();

        let result: SyncTransportResult;
        try {
          result = await options.transport(cloneItem(item));
        } catch (err) {
          result = {
            ok: false,
            kind: "transient",
            message: err instanceof Error ? err.message : String(err),
          };
        }

        item.updatedAt = now();

        if (result.ok) {
          item.status = "synced";
          delete item.lastError;
          continue;
        }

        if (result.kind === "conflict") {
          item.status = "conflict";
          item.lastError = result.message ?? "Remote revision conflict detected";
          item.conflict = {
            itemId: item.id,
            ...(item.projectId !== undefined ? { projectId: item.projectId } : {}),
            localRevision: item.payload.revision,
            remoteRevision: result.remoteRevision,
            conflictingPaths: [...result.conflictingPaths],
            policy: "manual",
            resolved: false,
          };
          continue;
        }

        item.lastError = result.message;
        if (result.kind === "transient" && item.attempts < item.maxRetries) {
          item.status = "retry_scheduled";
        } else {
          item.status = "failed";
        }
      }

      return getSnapshot();
    },

    resolveConflict(
      itemId: string,
      policy: Exclude<SyncConflictPolicy, "manual">,
    ): SyncQueueItem {
      if (!VALID_EXPLICIT_POLICIES.has(policy)) {
        throw new Error(
          `Invalid conflict resolution policy "${String(policy)}": choose 'keep-local', 'keep-remote', or 'fork-copy'.`,
        );
      }

      const item = items.find((candidate) => candidate.id === itemId);
      if (!item || item.status !== "conflict" || !item.conflict) {
        throw new Error(`No unresolved sync conflict found for item "${itemId}".`);
      }

      item.conflict.policy = policy;
      item.conflict.resolved = true;
      item.resolvedPolicy = policy;
      item.updatedAt = now();
      delete item.lastError;

      if (policy === "keep-remote") {
        item.status = "synced";
      } else {
        item.status = "queued";
        item.attempts = 0;
      }

      return cloneItem(item);
    },

    getSnapshot,
  };
}
