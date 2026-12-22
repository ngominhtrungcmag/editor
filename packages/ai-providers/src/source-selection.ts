/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { AI_SOURCE_IDS, createAiJobMetadata, type AiCostType, type AiSourceId } from "./source.js";
import { PROVIDER_IDS, providerCatalog, type ProviderId } from "./catalog.js";

export type AiCapability = string;

export type ProviderSelection = {
  source: AiSourceId;
  capability: AiCapability;
  provider: string;
  model: string;
  costType: AiCostType;
};

export type ProviderOption = {
  source: AiSourceId;
  capability: AiCapability;
  provider: string;
  model: string;
  displayName: string;
  costType: AiCostType;
  requiresCredential: boolean;
};

export class ProviderSelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderSelectionError";
  }
}

const LOCAL_MODELS = ["transcribe", "generate_speech", "semantic_listen", "dubbing"] as const;
const CLOUD_MODELS = ["speech", "transcription", "semantic-listen", "dubbing"] as const;

function capabilityMatches(modelCapability: string, requested: string): boolean {
  if (modelCapability === requested) return true;
  return requested === "speech" && (modelCapability === "text-to-speech" || modelCapability === "speech");
}

function source(value: unknown): value is AiSourceId {
  return typeof value === "string" && (AI_SOURCE_IDS as readonly string[]).includes(value);
}

/** Lists explicit source/provider/model choices without exposing credentials. */
export function listProviderOptions(capability: AiCapability, selectedSource: AiSourceId): ProviderOption[] {
  if (!source(selectedSource) || !capability.trim()) throw new ProviderSelectionError("Choose a valid AI source and capability");
  if (selectedSource === "voicestudio-local") {
    const model = LOCAL_MODELS.find((value) => value === capability) ?? (capability === "speech" ? "generate_speech" : undefined);
    return model ? [{
      source: selectedSource,
      capability,
      provider: "voicestudio",
      model,
      displayName: "VoiceStudio local",
      costType: "free",
      requiresCredential: false,
    }] : [];
  }
  if (selectedSource === "orbital-cloud") {
    const model = CLOUD_MODELS.find((value) => value === capability) ?? (capability === "speech" ? "speech" : undefined);
    return model ? [{
      source: selectedSource,
      capability,
      provider: "orbital-cloud",
      model,
      displayName: "Orbital Cloud",
      costType: "credits",
      requiresCredential: false,
    }] : [];
  }
  return PROVIDER_IDS.flatMap((provider) => {
    const catalog = providerCatalog[provider];
    return catalog.models
      .filter((model) => capabilityMatches(model.capability, capability))
      .map((model) => ({
        source: selectedSource,
        capability,
        provider,
        model: model.id,
        displayName: catalog.displayName,
        costType: "unavailable" as const,
        requiresCredential: !catalog.keyless,
      }));
  });
}

function isProvider(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

/** Validates a user-selected source/provider/model tuple before any request or key lookup. */
export function resolveProviderSelection(input: unknown): ProviderSelection {
  if (!input || typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype) {
    throw new ProviderSelectionError("Provider selection must be a plain object");
  }
  const value = input as Record<string, unknown>;
  const allowed = ["source", "capability", "provider", "model", "costType"];
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new ProviderSelectionError("Provider selection contains an unsupported field");
  const { source: selectedSource, capability, provider, model, costType } = value;
  if (!source(selectedSource) || typeof capability !== "string" || !capability.trim() || typeof provider !== "string" || !provider.trim() || typeof model !== "string" || !model.trim()) {
    throw new ProviderSelectionError("Provider selection requires source, capability, provider and model");
  }
  if (selectedSource === "byok") {
    if (!isProvider(provider)) throw new ProviderSelectionError("BYOK provider is not in the provider catalog");
    const catalogModel = providerCatalog[provider].models.find((candidate) => candidate.id === model && capabilityMatches(candidate.capability, capability));
    if (!catalogModel) throw new ProviderSelectionError("BYOK model does not support the requested capability");
    if (costType !== "provider" && costType !== "unavailable") throw new ProviderSelectionError("BYOK cost mode must be provider or unavailable");
  } else if (selectedSource === "voicestudio-local") {
    if (provider !== "voicestudio" || !LOCAL_MODELS.includes(model as (typeof LOCAL_MODELS)[number]) || costType !== "free") throw new ProviderSelectionError("VoiceStudio local selection is invalid");
  } else if (provider !== "orbital-cloud" || !CLOUD_MODELS.includes(model as (typeof CLOUD_MODELS)[number]) || costType !== "credits") {
    throw new ProviderSelectionError("Orbital Cloud selection is invalid");
  }
  return { source: selectedSource, capability, provider, model, costType: costType as AiCostType };
}

export function selectionMetadata(selection: ProviderSelection, fallbackReason?: string) {
  return createAiJobMetadata({
    source: selection.source,
    provider: selection.provider,
    model: selection.model,
    costType: selection.costType,
    ...(fallbackReason === undefined ? {} : { fallbackReason }),
  });
}
