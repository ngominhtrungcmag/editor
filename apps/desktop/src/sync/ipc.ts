/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { IpcMainEvent, WebContents } from "electron";
import { trustedSender } from "../credentials/ipc";
import type { OAuthSessionSummary, OAuthTokenVault } from "../credentials/oauth-vault";
import { MAIN_CHANNELS } from "../main-channels";
import type {
  OAuthSessionStatus,
  SyncConflictResolution,
  SyncEnqueueProjectRequest,
  SyncProjectFileInput,
} from "../main-channels";
import type { mainBridge } from "../main-manager";
import type { createOfflineSyncQueue } from "./offline-queue";
import { buildProjectSyncPayload, sanitizeSettingsForSync } from "./payload";

const VALID_CONFLICT_RESOLUTIONS = new Set<SyncConflictResolution>([
  "keep-local",
  "keep-remote",
  "fork-copy",
]);

const ALLOWED_ENQUEUE_PROJECT_KEYS = new Set([
  "projectId",
  "displayName",
  "baseRevision",
  "revision",
  "files",
  "settings",
]);

const ALLOWED_PROJECT_FILE_KEYS = new Set(["relativePath", "content", "sizeBytes"]);

export type SyncAndAuthIpcDeps = {
  oauthVault: Pick<OAuthTokenVault, "getSessionSummary" | "clearToken">;
  syncQueue: Pick<
    ReturnType<typeof createOfflineSyncQueue>,
    "enqueue" | "getSnapshot" | "resolveConflict"
  >;
  getContents: (event: Parameters<typeof trustedSender>[0]) => WebContents | undefined;
  appUrl: string;
};

function redactOAuthSummary(summary: OAuthSessionSummary): OAuthSessionStatus {
  return {
    authenticated: summary.authenticated,
    storageAvailable: summary.storageAvailable,
    hasRefreshToken: summary.hasRefreshToken,
    ...(summary.accountId !== undefined ? { accountId: summary.accountId } : {}),
    ...(summary.email !== undefined ? { email: summary.email } : {}),
    ...(summary.scope !== undefined ? { scope: summary.scope } : {}),
    ...(summary.expiresAt !== undefined ? { expiresAt: summary.expiresAt } : {}),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
  );
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSafeProjectRelativePath(value: string): boolean {
  if (!value || value !== value.trim() || value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value)) {
    return false;
  }
  const parts = value.split("/");
  return parts.every((part) => part.length > 0 && part !== "." && part !== "..");
}

function parseProjectFileInput(value: unknown): SyncProjectFileInput {
  if (!isPlainObject(value)) {
    throw new Error("Invalid sync project enqueue request");
  }
  for (const key of Object.keys(value)) {
    if (!ALLOWED_PROJECT_FILE_KEYS.has(key)) {
      throw new Error("Invalid sync project enqueue request");
    }
  }
  if (
    typeof value.relativePath !== "string"
    || !isSafeProjectRelativePath(value.relativePath)
    || !isNonNegativeSafeInt(value.sizeBytes)
    || (value.content !== undefined && typeof value.content !== "string")
  ) {
    throw new Error("Invalid sync project enqueue request");
  }
  return {
    relativePath: value.relativePath,
    sizeBytes: value.sizeBytes,
    ...(value.content !== undefined ? { content: value.content } : {}),
  };
}

function parseEnqueueProjectRequest(
  value: unknown,
): Required<Pick<SyncEnqueueProjectRequest, "projectId" | "displayName" | "baseRevision" | "revision" | "files">> & {
  settings?: Record<string, unknown>;
} {
  if (!isPlainObject(value)) {
    throw new Error("Invalid sync project enqueue request");
  }
  for (const key of Object.keys(value)) {
    if (!ALLOWED_ENQUEUE_PROJECT_KEYS.has(key)) {
      throw new Error("Invalid sync project enqueue request");
    }
  }
  if (
    typeof value.projectId !== "string"
    || value.projectId.trim().length === 0
    || !isNonNegativeSafeInt(value.baseRevision)
    || !Array.isArray(value.files)
  ) {
    throw new Error("Invalid sync project enqueue request");
  }

  let displayName = value.projectId;
  if (value.displayName !== undefined) {
    if (typeof value.displayName !== "string" || value.displayName.trim().length === 0) {
      throw new Error("Invalid sync project enqueue request");
    }
    displayName = value.displayName;
  }

  let revision = value.baseRevision + 1;
  if (value.revision !== undefined) {
    if (!isNonNegativeSafeInt(value.revision) || value.revision < value.baseRevision) {
      throw new Error("Invalid sync project enqueue request");
    }
    revision = value.revision;
  }

  const files = value.files.map(parseProjectFileInput);

  let settings: Record<string, unknown> | undefined;
  if (value.settings !== undefined) {
    if (!isPlainObject(value.settings)) {
      throw new Error("Invalid sync project enqueue request");
    }
    settings = value.settings;
  }

  return {
    projectId: value.projectId,
    displayName,
    baseRevision: value.baseRevision,
    revision,
    files,
    ...(settings !== undefined ? { settings } : {}),
  };
}

function parseConflictResolutionRequest(
  value: unknown,
): { entryId: string; resolution: SyncConflictResolution } {
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const data = value as Record<string, unknown>;
    const keys = Object.keys(data);
    if (
      keys.length === 2
      && Object.hasOwn(data, "entryId")
      && Object.hasOwn(data, "resolution")
      && typeof data.entryId === "string"
      && data.entryId.trim().length > 0
      && typeof data.resolution === "string"
      && VALID_CONFLICT_RESOLUTIONS.has(data.resolution as SyncConflictResolution)
    ) {
      return {
        entryId: data.entryId,
        resolution: data.resolution as SyncConflictResolution,
      };
    }
  }
  throw new Error("Invalid sync conflict resolution request");
}

/**
 * Registers trusted-sender-only IPC handlers for redacted OAuth session status
 * and non-blocking offline sync queue inspection/conflict resolution.
 */
export function registerSyncAndAuthIpc(
  bridge: Pick<typeof mainBridge, "handle">,
  { oauthVault, syncQueue, getContents, appUrl }: SyncAndAuthIpcDeps,
): void {
  function authorize(event: IpcMainEvent) {
    if (!trustedSender(event, getContents(event), appUrl)) {
      throw new Error("Untrusted sync/auth request");
    }
  }

  bridge.handle(MAIN_CHANNELS.OAUTH_STATUS, async (request, event) => {
    authorize(event);
    if (request !== undefined) throw new Error("Invalid OAuth status request");
    return redactOAuthSummary(await oauthVault.getSessionSummary());
  });

  bridge.handle(MAIN_CHANNELS.OAUTH_CLEAR, async (request, event) => {
    authorize(event);
    if (request !== undefined) throw new Error("Invalid OAuth clear request");
    await oauthVault.clearToken();
    return redactOAuthSummary(await oauthVault.getSessionSummary());
  });

  bridge.handle(MAIN_CHANNELS.SYNC_QUEUE_SNAPSHOT, (request, event) => {
    authorize(event);
    if (request !== undefined) throw new Error("Invalid sync queue snapshot request");
    return syncQueue.getSnapshot();
  });

  bridge.handle(MAIN_CHANNELS.SYNC_QUEUE_RESOLVE_CONFLICT, (request, event) => {
    authorize(event);
    const { entryId, resolution } = parseConflictResolutionRequest(request);
    return syncQueue.resolveConflict(entryId, resolution);
  });

  bridge.handle(MAIN_CHANNELS.SYNC_ENQUEUE_PROJECT, (request, event) => {
    authorize(event);
    const parsed = parseEnqueueProjectRequest(request);
    const sanitizedSettings = parsed.settings
      ? sanitizeSettingsForSync(parsed.settings, parsed.revision)
      : undefined;
    const payload = buildProjectSyncPayload({
      projectId: parsed.projectId,
      displayName: parsed.displayName,
      revision: parsed.revision,
      baseRevision: parsed.baseRevision,
      files: parsed.files,
      ...(sanitizedSettings ? { metadata: { settings: sanitizedSettings.settings } } : {}),
    });
    const entry = syncQueue.enqueue(payload);
    return {
      entry,
      snapshot: syncQueue.getSnapshot(),
    };
  });
}
