/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { CatalogModel, ProviderId, providerCatalog } from "./catalog.js";
import type { AiJobMetadata } from "./source.js";

type ModelOf<P extends ProviderId> = (typeof providerCatalog)[P]["models"][number]["id"];

export interface ProviderCredential {
  provider: ProviderId;
  key: string;
}

export interface ProviderRequestOptions {
  credential?: ProviderCredential;
  signal?: AbortSignal;
}

export type ProviderJobRef =
  | { provider: "google"; model: ModelOf<"google">; id: string }
  | { provider: "elevenlabs"; model: ModelOf<"elevenlabs">; id: string }
  | { provider: "runway"; model: ModelOf<"runway">; id: string }
  | { provider: "openai"; model: ModelOf<"openai">; id: string }
  | { provider: "apple"; model: ModelOf<"apple">; id: string }
  | {
      provider: "fal";
      model: ModelOf<"fal">;
      id: string;
      /** Server-side queue data. Pass the full reference to poll and cancel. */
      queue: {
        statusUrl: string;
        responseUrl: string;
        cancelUrl: string;
        numImages: number;
        outputFormat: "jpeg" | "png" | "webp" | "mp4";
      };
    };

export interface GeneratedMedia {
  mediaType: CatalogModel["output"][number];
  bytes: Uint8Array<ArrayBuffer>;
}

export type ProviderJob = ProviderJobRef &
  ({ status: "queued" | "running" } | { status: "completed"; outputs: GeneratedMedia[] }) & {
    /** Optional redacted source metadata. Credentials never belong here. */
    metadata?: AiJobMetadata;
  };

export type CancelResult = "cancelled" | "cancellation-requested" | "already-completed" | "unavailable";
export type CredentialValidation = "valid" | "invalid" | "unavailable";

export interface ProviderAdapter {
  submit(input: unknown, options: ProviderRequestOptions): Promise<ProviderJob>;
  poll(job: ProviderJobRef, options: ProviderRequestOptions): Promise<ProviderJob>;
  cancel(job: ProviderJobRef, options: ProviderRequestOptions): Promise<CancelResult>;
  validateCredential(options: ProviderRequestOptions): Promise<CredentialValidation>;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
