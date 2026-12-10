/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { elevenlabsAdapter } from "./elevenlabs.js";
import { falAdapter } from "./fal.js";
import { googleAdapter } from "./google.js";
import { createHttp } from "./http.js";
import type { FetchLike, ProviderAdapter } from "./types.js";
import type { ProviderId } from "./catalog.js";

export interface ProviderRegistryOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
}

export function createProviderRegistry(
  options: ProviderRegistryOptions = {},
): ReadonlyMap<ProviderId, ProviderAdapter> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000)
    throw new RangeError("Invalid provider timeout.");
  const request = createHttp(options.fetch ?? ((url, init) => fetch(url, init)), timeoutMs);
  return new Map<ProviderId, ProviderAdapter>([
    ["google", googleAdapter(request)],
    ["fal", falAdapter(request)],
    ["elevenlabs", elevenlabsAdapter(request)],
  ]);
}
