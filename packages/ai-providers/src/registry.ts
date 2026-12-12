/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { appleAdapter } from "./apple.js";
import type { AppleSpeak, AppleUpscale } from "./apple.js";
import { elevenlabsAdapter } from "./elevenlabs.js";
import { falAdapter } from "./fal.js";
import { runwayAdapter } from "./runway.js";
import { openaiAdapter } from "./openai.js";
import { googleAdapter } from "./google.js";
import { createHttp } from "./http.js";
import type { FetchLike, ProviderAdapter } from "./types.js";
import type { ProviderId } from "./catalog.js";

export interface ProviderRegistryOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
  /** On-device speech; the Apple provider exists only where this is given (the desktop app on macOS). */
  appleSpeak?: AppleSpeak;
  /** On-device upscaling (macOS 26+); without it the Apple upscale model is unavailable. */
  appleUpscale?: AppleUpscale;
}

export function createProviderRegistry(
  options: ProviderRegistryOptions = {},
): ReadonlyMap<ProviderId, ProviderAdapter> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000)
    throw new RangeError("Invalid provider timeout.");
  const request = createHttp(options.fetch ?? ((url, init) => fetch(url, init)), timeoutMs);
  const adapters = new Map<ProviderId, ProviderAdapter>([
    ["google", googleAdapter(request)],
    ["fal", falAdapter(request)],
    ["elevenlabs", elevenlabsAdapter(request)],
    ["openai", openaiAdapter(request)],
    ["runway", runwayAdapter(request)],
  ]);
  if (options.appleSpeak) adapters.set("apple", appleAdapter(options.appleSpeak, options.appleUpscale));
  return adapters;
}
