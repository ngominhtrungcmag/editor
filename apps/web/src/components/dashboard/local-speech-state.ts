/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { LocalAsrModelState, LocalAsrModelsState } from "@desktop-host/main-channels";

export const RECOMMENDED_MODEL_ID = "large-v3-turbo-q5";

/** Installed models keep catalog order; the rest put the recommended model first. */
export function groupModels(models: LocalAsrModelState[]) {
  const rest = models.filter((model) => model.status !== "installed");
  return {
    installed: models.filter((model) => model.status === "installed"),
    available: [
      ...rest.filter((model) => model.id === RECOMMENDED_MODEL_ID),
      ...rest.filter((model) => model.id !== RECOMMENDED_MODEL_ID),
    ],
  };
}

export function formatModelSize(bytes: number): string {
  return bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(1)} GB` : `${Math.round(bytes / 1_000_000)} MB`;
}

export function formatModelProgress(received: number, total: number): string {
  const amount = total >= 1_000_000_000 ? (received / 1_000_000_000).toFixed(1) : Math.round(received / 1_000_000);
  return `${amount} of ${formatModelSize(total)}`;
}

export function modelRowAction(model: LocalAsrModelState, override: string | null) {
  switch (model.status) {
    case "available": return model.error ? "retry" : "install";
    case "downloading": return "download";
    case "verifying": return "verify";
    case "installed": return override ? "manage" : model.selected ? "selected" : "use";
  }
}

export function localSpeechSwitch(enabled: boolean, saving: boolean, state?: LocalAsrModelsState) {
  const installed = state?.models.some((model) => model.status === "installed");
  if (state?.override) {
    return {
      disabled: saving || (!enabled && !state.overrideReady),
      description: state.overrideReady
        ? "Uses the model set by ORBITAL_ASR_MODEL. No audio is uploaded."
        : "The ORBITAL_ASR_MODEL file or its speech engine is unavailable. Check the path or unset the override and restart.",
    };
  }
  const description = state?.helperReady === false
    ? "This build does not include a speech engine, so models cannot run."
    : state && !installed
      ? "Install a model below first."
      : "Uses the model selected below. No audio is uploaded, in Cloud or BYOK mode.";
  return {
    disabled: saving || (!enabled && (!state?.helperReady || !installed)),
    description,
  };
}
