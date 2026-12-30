/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { LocalAsrModelState, LocalAsrModelsState } from "@desktop-host/main-channels";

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
  const description = state?.helperReady === false
    ? "This build does not include the Whisper engine, so models cannot run."
    : state && !installed && !state.override
      ? "Install a model below first."
      : "Transcribes on this computer with no audio upload. This setting is independent of Cloud and BYOK generation.";
  return {
    disabled: saving || (!enabled && (!state?.helperReady || (!installed && !state.override))),
    description,
  };
}
