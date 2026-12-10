/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Bring-your-own-key generation: the shared contract between the editor UI,
// the desktop main-process gateway, the CLI and the MCP proxy. Browser-safe:
// only the provider catalog, never adapters or credentials.

import { PROVIDER_IDS, isProviderId, providerCatalog } from "@diffusionstudio/ai-providers/catalog";
import type { ProviderId } from "@diffusionstudio/ai-providers/catalog";
import { DapiError } from "./errors";
import type { DapiErrorCode } from "./errors";

export { PROVIDER_IDS as BYOK_PROVIDER_IDS, isProviderId as isByokProvider, providerCatalog as byokCatalog };
export type { ProviderId as ByokProvider };

/** Every BYOK job id: this prefix and a UUID, allocated by the main process. */
export const BYOK_JOB_PREFIX = "byok:";

export function isByokJobId(id: unknown): id is string {
  return typeof id === "string" && id.startsWith(BYOK_JOB_PREFIX);
}

/** The model id each provider runs, from the catalog. */
export const BYOK_MODEL_IDS = PROVIDER_IDS.map((provider) => providerCatalog[provider].model.id);

/** Request fields BYOK models take besides `model` and `prompt`, from the catalog. */
export const BYOK_FIELDS = ["style", "voice", "imageSize", "numImages", "outputFormat"] as const;

/**
 * Cloud-only flags a BYOK request must not carry. Checked before any file is
 * resolved, uploaded or any network request is made.
 */
export function byokCloudOnlyFlag(args: { estimate?: unknown; maxCredits?: unknown }): "estimate" | "maxCredits" | null {
  if (args.estimate !== undefined) return "estimate";
  if (args.maxCredits !== undefined) return "maxCredits";
  return null;
}

/**
 * Where a BYOK job's files go, settled before the paid request: the project
 * library of the project open at submit (`projectDir`), at `path` or under the
 * provider's file names when null; or a path on disk (null: a temp dir).
 */
export type ByokTarget =
  | { kind: "library"; projectDir: string; path: string | null }
  | { kind: "disk"; path: string | null };

export type ByokJobStatus = "queued" | "running" | "succeeded" | "failed" | "canceled";

/**
 * Why a BYOK call failed, for the UI to explain and offer the right action.
 * `submit-unknown`: the paid request may have been accepted and billed; it is never retried.
 */
export type ByokErrorReason =
  | "no-credential"
  | "agent-access-off"
  | "invalid-credential"
  | "rate-limited"
  | "provider-failed"
  | "submit-unknown"
  | "not-found"
  | "unsupported"
  | "invalid-input";

/** A BYOK failure: the DapiError code CLI/MCP callers branch on, plus the reason the editor explains. */
export class ByokError extends DapiError {
  readonly reason: ByokErrorReason;

  constructor(code: DapiErrorCode, reason: ByokErrorReason, message: string, options?: { cause?: unknown }) {
    super(code, message, options);
    this.name = "ByokError";
    this.reason = reason;
  }
}

/** A BYOK job as the gateway reports it. Never carries a credential. */
export type ByokJobView = {
  id: string;
  provider: ProviderId;
  model: string;
  status: ByokJobStatus;
  /** The project a library job is bound to at submit; absent for a disk target. */
  projectDir?: string;
  /** When the job was submitted, ms since the epoch. */
  createdAt: number;
  /** BYOK cost is not verified in this milestone. */
  cost: "unavailable";
  /** Saved files: library `src` and absolute `path` once imported. */
  assets: { filename: string; path?: string; src?: string }[];
  /** Set when the files wait for their project to be reopened. */
  pendingProject?: string;
  error?: { code: string; message: string };
  /** A caveat on the status, such as a cancellation the provider has only been asked for. */
  note?: string;
};

/** What the gateway asks the renderer to import into the project open at `projectDir`. */
export type ByokImportRequest = {
  jobId: string;
  projectDir: string;
  path: string | null;
  provider: ProviderId;
  model: string;
  files: { filename: string; mediaType: string; bytes: Uint8Array }[];
};

/** A file as imported: its library `src` and absolute `path`. */
export type ByokImportedFile = { filename: string; path: string; src: string };
