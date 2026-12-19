/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { awaitTauriDocument, installTauriDesktop, isTauriDesktop } from "./tauri-desktop";

async function bootstrap(): Promise<void> {
  const tauri = import.meta.env.MODE === "tauri";
  if (tauri) console.info("orbital-boot: module started");
  try {
    if (tauri) await awaitTauriDocument();
    await installTauriDesktop();
    if (tauri) {
      if (!isTauriDesktop()) throw new Error("Tauri desktop bridge is unavailable");
      console.info("orbital-boot: desktop bridge ready");
    }
    await import("../index");
    if (tauri) console.info("orbital-boot: app module loaded");
  } catch (error) {
    if (!tauri) throw error;
    console.error("orbital-boot: module initialization failed");
    const status = document.createElement("p");
    status.setAttribute("role", "alert");
    status.textContent = "Orbital Studio could not start. Quit and reopen the app to try again.";
    document.getElementById("root")?.replaceChildren(status);
  }
}

void bootstrap();
