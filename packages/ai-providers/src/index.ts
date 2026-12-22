/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export { ProviderError, type ProviderErrorCode } from "./errors.js";
export type { AppleSpeak, AppleUpscale } from "./apple.js";
export { sniffImage } from "./validation.js";
export { validateFalJob } from "./fal.js";
export { imageOutput, MAX_MEDIA_BYTES, mp3Output, mp4Output, wavOutput } from "./media.js";
export { createProviderRegistry, type ProviderRegistryOptions } from "./registry.js";
export {
  AI_SOURCE_IDS,
  AiSourceRoutingError,
  assertAiSourceRoute,
  assertNoCloudFallback,
  createAiJobMetadata,
  isAiSourceId,
  type AiCostType,
  type AiJobMetadata,
  type AiSourceId,
} from "./source.js";
export type {
  CancelResult,
  CredentialValidation,
  FetchLike,
  GeneratedMedia,
  ProviderAdapter,
  ProviderCredential,
  ProviderJob,
  ProviderJobRef,
  ProviderRequestOptions,
} from "./types.js";
export {
  listProviderOptions,
  ProviderSelectionError,
  resolveProviderSelection,
  selectionMetadata,
  type AiCapability,
  type ProviderOption,
  type ProviderSelection,
} from "./source-selection.js";
