/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// BYOK Voice in the Cloud's prompt-box menus: the models and voices a user's
// enabled providers offer, as the Cloud's ModelMenu and VoiceMenu list them.

import { appleVoiceAvailable } from "@/lib/apple-ai";
import { byokCatalog } from "@diffusionstudio/dapi";

import { ELEVENLABS_VOICE_OPTIONS, GEMINI_VOICE_OPTIONS, MODEL_OPTIONS, voiceThumbnail } from "./config";

import type { ByokProvider } from "@diffusionstudio/dapi";
import type { VoiceOption } from "./config";

/** "vi-VN" as "Vietnamese (Vietnam)"; any other value as it is. */
export const languageName = (value: string) => {
  try {
    return /^[a-z]{2,3}-[A-Z]{2}$/.test(value) ? new Intl.DisplayNames(undefined, { type: "language" }).of(value) ?? value : value;
  } catch {
    return value;
  }
};

type VoiceSpec = { default: string; values: readonly string[] };
const catalogVoice = (provider: ByokProvider) => (byokCatalog[provider].models[0].input as { voice?: VoiceSpec }).voice;

/** An entry of the model menu; `id` is the catalog's model id, so it names the provider too. */
export type ByokVoiceModel = { provider: ByokProvider; id: string; name: string; description: string; icon: string };

/** The providers that speak: the enabled ones whose model is text-to-speech. */
export const voiceProviders = (enabled: readonly ByokProvider[]) =>
  enabled.filter((id) => byokCatalog[id].models[0].capability === "text-to-speech");

/** The model menu's entries for the enabled providers: Gemini as the Cloud lists it, the others described here. */
export function byokVoiceModels(enabled: readonly ByokProvider[]): ByokVoiceModel[] {
  return voiceProviders(enabled).map((provider) => {
    const { id } = byokCatalog[provider].models[0];
    const cloud = MODEL_OPTIONS.find((option) => option.id === id);
    if (cloud) return { provider, id, name: cloud.name, description: cloud.description, icon: cloud.icon };
    if (provider === "openai") return { provider, id, name: "OpenAI TTS", icon: "large-openai", description: "AI-generated speech with OpenAI Realtime." };
    if (provider === "apple") return { provider, id, name: "Apple Speech", icon: "mac-device", description: "On this Mac, free. Pick a language." };
    return { provider, id, name: "ElevenLabs Multilingual v2", icon: "large-elevenlabs", description: "Expressive speech in 29 languages." };
  });
}

/** The voices the voice menu lists for a provider: its catalog's, shown as the Cloud shows them. */
export function byokVoiceOptions(provider: ByokProvider): VoiceOption[] {
  const values = (catalogVoice(provider)?.values ?? []).filter((voice) => provider !== "apple" || appleVoiceAvailable(voice));
  if (provider === "google") return GEMINI_VOICE_OPTIONS.filter((option) => values.includes(option.value));
  if (provider === "elevenlabs") {
    // The catalog names voices; the Cloud's options are keyed by id, so a name without one gets a plain entry.
    return values.map((name, index) =>
      ELEVENLABS_VOICE_OPTIONS.find((option) => option.label === name) ??
      { value: name, label: name, thumbnail: voiceThumbnail(index), description: "ElevenLabs voice" });
  }
  return values.map((value, index) => ({ value, label: languageName(value), thumbnail: voiceThumbnail(index), description: "Built-in voice" }));
}

/** The menu value of the catalog's default voice. */
export function byokVoiceDefault(provider: ByokProvider): string | undefined {
  const spec = catalogVoice(provider);
  if (!spec) return undefined;
  const options = byokVoiceOptions(provider);
  const selected = provider === "elevenlabs" ? options.find((option) => option.label === spec.default) : options.find((option) => option.value === spec.default);
  return (selected ?? options[0])?.value;
}

/** What a request sends for a menu value: ElevenLabs takes the voice's name, not its id. */
export function byokVoiceSubmit(provider: ByokProvider, value: unknown): unknown {
  if (provider !== "elevenlabs") return value;
  return byokVoiceOptions(provider).find((option) => option.value === value)?.label ?? value;
}
