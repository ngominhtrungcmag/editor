/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** The supported execution sources for an AI capability. */
export const AI_SOURCE_IDS = ["voicestudio-local", "byok", "orbital-cloud"] as const;
export type AiSourceId = (typeof AI_SOURCE_IDS)[number];

/** How a job is charged. Credentials and prices are deliberately not part of this contract. */
export type AiCostType = "credits" | "provider" | "free" | "unavailable";

/** Redacted, stable metadata that can be shown in history, logs, and sync payloads. */
export interface AiJobMetadata {
  source: AiSourceId;
  provider: string;
  model: string;
  costType: AiCostType;
  fallbackReason?: string;
}

export class AiSourceRoutingError extends Error {
  readonly source: AiSourceId;
  readonly target: AiSourceId;

  constructor(source: AiSourceId, target: AiSourceId) {
    super(`AI source ${source} cannot route to ${target}. Choose an explicit compatible source.`);
    this.name = "AiSourceRoutingError";
    this.source = source;
    this.target = target;
  }
}

const isSource = (value: unknown): value is AiSourceId =>
  typeof value === "string" && (AI_SOURCE_IDS as readonly string[]).includes(value);

export const isAiSourceId = isSource;

/**
 * Reject a route that would cross the selected source boundary. In particular,
 * local and BYOK requests never silently retry through Orbital Cloud.
 */
export function assertAiSourceRoute(source: AiSourceId, target: AiSourceId): void {
  if (!isSource(source) || !isSource(target)) throw new TypeError("Invalid AI source");
  if (source !== target) throw new AiSourceRoutingError(source, target);
}

/** Explicit guard for fallback code paths. */
export function assertNoCloudFallback(source: AiSourceId, fallback: AiSourceId): void {
  if ((source === "byok" || source === "voicestudio-local") && fallback === "orbital-cloud") {
    throw new AiSourceRoutingError(source, fallback);
  }
}

const COST_TYPES = ["credits", "provider", "free", "unavailable"] as const;
const METADATA_KEYS = ["source", "provider", "model", "costType", "fallbackReason"] as const;

/**
 * Validate and copy job metadata. The allow-list keeps credentials, prompts,
 * and provider responses out of a metadata object that may be persisted or synced.
 */
export function createAiJobMetadata(input: AiJobMetadata): AiJobMetadata {
  if (!input || typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype) {
    throw new TypeError("AI job metadata must be a plain object");
  }
  const keys = Object.keys(input);
  if (keys.some((key) => !(METADATA_KEYS as readonly string[]).includes(key))) {
    throw new TypeError("AI job metadata contains an unsupported field");
  }
  if (!isSource(input.source)) throw new TypeError("Invalid AI job source");
  if (typeof input.provider !== "string" || input.provider.trim() === "") throw new TypeError("AI job provider is required");
  if (typeof input.model !== "string" || input.model.trim() === "") throw new TypeError("AI job model is required");
  if (!(COST_TYPES as readonly string[]).includes(input.costType)) throw new TypeError("Invalid AI job cost type");
  if (input.source === "orbital-cloud" && input.costType !== "credits") {
    throw new TypeError("Orbital Cloud jobs must use credits cost type");
  }
  if (input.source === "voicestudio-local" && input.costType !== "free" && input.costType !== "unavailable") {
    throw new TypeError("VoiceStudio local jobs must use free or unavailable cost type");
  }
  if (input.source === "byok" && input.costType !== "provider" && input.costType !== "unavailable") {
    throw new TypeError("BYOK jobs must use provider or unavailable cost type");
  }
  if (input.fallbackReason !== undefined && (typeof input.fallbackReason !== "string" || input.fallbackReason.length > 2_000)) {
    throw new TypeError("Invalid AI job fallback reason");
  }
  return {
    source: input.source,
    provider: input.provider,
    model: input.model,
    costType: input.costType,
    ...(input.fallbackReason === undefined ? {} : { fallbackReason: input.fallbackReason }),
  };
}

