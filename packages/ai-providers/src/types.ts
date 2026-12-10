/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { ProviderId, providerCatalog } from "./catalog.js";

export interface ProviderCredential {
  provider: ProviderId;
  key: string;
}

export interface ProviderRequestOptions {
  credential?: ProviderCredential;
  signal?: AbortSignal;
}

export type ProviderJobRef =
  | { provider: "google"; model: typeof providerCatalog.google.model.id; id: string }
  | { provider: "elevenlabs"; model: typeof providerCatalog.elevenlabs.model.id; id: string }
  | {
      provider: "fal";
      model: typeof providerCatalog.fal.model.id;
      id: string;
      /** Server-side queue data. Pass the full reference to poll and cancel. */
      queue: {
        statusUrl: string;
        responseUrl: string;
        cancelUrl: string;
        numImages: number;
        outputFormat: (typeof providerCatalog.fal.model.input.outputFormat.values)[number];
      };
    };

export interface GeneratedMedia {
  mediaType: (typeof providerCatalog)[ProviderId]["model"]["output"][number];
  bytes: Uint8Array<ArrayBuffer>;
}

export type ProviderJob = ProviderJobRef &
  ({ status: "queued" | "running" } | { status: "completed"; outputs: GeneratedMedia[] });

export type CancelResult = "cancelled" | "cancellation-requested" | "already-completed" | "unavailable";
export type CredentialValidation = "valid" | "invalid" | "unavailable";

export interface ProviderAdapter {
  submit(input: unknown, options: ProviderRequestOptions): Promise<ProviderJob>;
  poll(job: ProviderJobRef, options: ProviderRequestOptions): Promise<ProviderJob>;
  cancel(job: ProviderJobRef, options: ProviderRequestOptions): Promise<CancelResult>;
  validateCredential(options: ProviderRequestOptions): Promise<CredentialValidation>;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
