/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createSignal } from "solid-js";
import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { isLegacyDesktop } from "./desktop";
import { mainBridge } from "./ipc";

const [filmHarness, setEnabled] = createSignal(true);
export { filmHarness };

const hasHost = () => !!globalThis.window?.desktop && !isLegacyDesktop();
let revision = 0;

async function requestEnabled(enabled?: boolean): Promise<void> {
  const requestedAt = revision;
  const current = enabled === undefined
    ? await mainBridge.call(MAIN_CHANNELS.PRODUCTION_ENABLED_GET, undefined)
    : await mainBridge.call(MAIN_CHANNELS.PRODUCTION_ENABLED_SET, enabled);
  // An older reply must not undo a broadcast from main.
  if (requestedAt === revision && typeof current === "boolean") setEnabled(current);
}

if (hasHost()) {
  mainBridge.handle(MAIN_CHANNELS.PRODUCTION_ENABLED_CHANGED, (enabled) => {
    revision++;
    setEnabled(enabled);
  });
  void requestEnabled().catch(() => {});
}

export async function setFilmHarness(enabled: boolean): Promise<void> {
  if (hasHost()) await requestEnabled(enabled);
}
