/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createHash } from "node:crypto";
import { extname } from "node:path";

export const SYNC_SCHEMA_VERSION = 1 as const;
export const V1_MAX_SYNC_FILE_BYTES = 1024 * 1024;

export type SyncedSettingsPayload = {
  version: typeof SYNC_SCHEMA_VERSION;
  revision: number;
  updatedAt: string;
  settings: Record<string, unknown>;
};

export type SyncedProjectFile = {
  relativePath: string;
  content: string;
  sizeBytes: number;
  sha256: string;
};

export type LocalOnlyMediaRef = {
  relativePath: string;
  sizeBytes: number;
  storage: "local-only";
  reason: "large-media-v1";
};

export type SyncedProjectPayload = {
  version: typeof SYNC_SCHEMA_VERSION;
  projectId: string;
  displayName: string;
  revision: number;
  baseRevision?: number;
  updatedAt: string;
  files: SyncedProjectFile[];
  localMedia: LocalOnlyMediaRef[];
  metadata: Record<string, unknown>;
};

const FORBIDDEN_CREDENTIAL_KEY_RE =
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|password|passwd|authorization|cookie|private[_-]?key|credential)/i;

const FORBIDDEN_CREDENTIAL_VALUE_PATTERNS = [
  /^\s*Bearer\s+\S+/i,
  /\bsk-[A-Za-z0-9_-]{8,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{8,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

const LOCAL_ONLY_MEDIA_EXTENSIONS = new Set([
  ".mp4",
  ".mov",
  ".webm",
  ".mkv",
  ".avi",
  ".wav",
  ".mp3",
  ".flac",
  ".aac",
  ".m4a",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".glb",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function hasForbiddenCredentialValue(value: string): boolean {
  return FORBIDDEN_CREDENTIAL_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

/**
 * Recursively asserts that `payload` contains no credential-like keys or
 * secret/token-like string values before leaving the local machine.
 */
export function assertNoCredentialsInPayload(payload: unknown): void {
  const seen = new Set<object>();

  const visit = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      if (hasForbiddenCredentialValue(node)) {
        throw new Error(`Sync payload contains forbidden credential-like value at "${path}".`);
      }
      return;
    }

    if (node === null || typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        visit(node[i], `${path}[${i}]`);
      }
      return;
    }

    for (const [key, value] of Object.entries(node)) {
      const nextPath = path ? `${path}.${key}` : key;
      if (FORBIDDEN_CREDENTIAL_KEY_RE.test(key)) {
        throw new Error(`Sync payload contains forbidden credential key "${nextPath}".`);
      }
      visit(value, nextPath);
    }
  };

  visit(payload, "");
}

function stripCredentialKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripCredentialKeys);
  }
  if (!isPlainObject(value)) {
    return value;
  }

  const clean: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_CREDENTIAL_KEY_RE.test(key)) continue;
    clean[key] = stripCredentialKeys(item);
  }
  return clean;
}

/**
 * Strips credential-like keys from raw settings, preserves safe editor
 * preferences, validates `revision`, and runs `assertNoCredentialsInPayload`.
 */
export function sanitizeSettingsForSync(
  raw: Record<string, unknown>,
  revision: number,
  updatedAt?: string,
): SyncedSettingsPayload {
  if (!isNonNegativeInt(revision)) {
    throw new Error(`Invalid settings sync revision (${String(revision)}): expected non-negative integer.`);
  }

  const sanitized = stripCredentialKeys(raw) as Record<string, unknown>;
  const payload: SyncedSettingsPayload = {
    version: SYNC_SCHEMA_VERSION,
    revision,
    updatedAt: updatedAt ?? new Date().toISOString(),
    settings: sanitized,
  };

  assertNoCredentialsInPayload(payload);
  return payload;
}

/**
 * Returns `true` when a file is a media asset or exceeds `V1_MAX_SYNC_FILE_BYTES`,
 * keeping large/binary media strictly local in V1.
 */
export function isLocalOnlyMediaV1(relativePath: string, sizeBytes: number): boolean {
  if (sizeBytes > V1_MAX_SYNC_FILE_BYTES) return true;
  const ext = extname(relativePath).toLowerCase();
  return LOCAL_ONLY_MEDIA_EXTENSIONS.has(ext);
}

/**
 * Builds a revisioned project sync payload containing text source/metadata
 * with SHA-256 hashes while keeping large/binary media in `localMedia` only.
 */
export function buildProjectSyncPayload(input: {
  projectId: string;
  displayName: string;
  revision: number;
  baseRevision?: number;
  updatedAt?: string;
  files: Array<{ relativePath: string; content?: string; sizeBytes: number }>;
  metadata?: Record<string, unknown>;
}): SyncedProjectPayload {
  if (typeof input.projectId !== "string" || input.projectId.trim().length === 0) {
    throw new Error("Project sync payload requires a non-empty projectId.");
  }
  if (!isNonNegativeInt(input.revision)) {
    throw new Error(`Invalid project sync revision (${String(input.revision)}): expected non-negative integer.`);
  }
  if (
    input.baseRevision !== undefined
    && (!isNonNegativeInt(input.baseRevision) || input.baseRevision > input.revision)
  ) {
    throw new Error(
      `Invalid baseRevision (${String(input.baseRevision)}) for revision ${input.revision}.`,
    );
  }

  const files: SyncedProjectFile[] = [];
  const localMedia: LocalOnlyMediaRef[] = [];

  for (const file of input.files) {
    if (isLocalOnlyMediaV1(file.relativePath, file.sizeBytes)) {
      localMedia.push({
        relativePath: file.relativePath,
        sizeBytes: file.sizeBytes,
        storage: "local-only",
        reason: "large-media-v1",
      });
      continue;
    }

    if (typeof file.content !== "string") {
      throw new Error(`Syncable text file "${file.relativePath}" is missing string content.`);
    }

    files.push({
      relativePath: file.relativePath,
      content: file.content,
      sizeBytes: file.sizeBytes,
      sha256: createHash("sha256").update(file.content, "utf8").digest("hex"),
    });
  }

  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  localMedia.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  const payload: SyncedProjectPayload = {
    version: SYNC_SCHEMA_VERSION,
    projectId: input.projectId,
    displayName: input.displayName,
    revision: input.revision,
    ...(input.baseRevision !== undefined ? { baseRevision: input.baseRevision } : {}),
    updatedAt: input.updatedAt ?? new Date().toISOString(),
    files,
    localMedia,
    metadata: input.metadata ? (structuredClone(input.metadata) as Record<string, unknown>) : {},
  };

  assertNoCredentialsInPayload(payload);
  return payload;
}
