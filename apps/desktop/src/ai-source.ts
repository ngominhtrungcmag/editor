/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The app-wide AI source: Diffusion Studio Cloud or the user's own keys. A
// billing boundary, so it lives in main, apart from the credential vault:
// saved keys never change it.

import { readFileSync } from "node:fs";
import { writeFileAtomic } from "./atomic";
import { trustedSender } from "./credentials/ipc";
import { MAIN_CHANNELS } from "./main-channels";

import type { BrowserWindow, WebContents } from "electron";
import type { AiSource } from "./main-channels";
import type { mainBridge } from "./main-manager";

export const BYOK_REFUSES_CLOUD =
  "AI source is BYOK (your own keys), so Diffusion Studio Cloud is off. Use --provider <id>, or switch to Cloud in Settings > AI source.";
export const CLOUD_REFUSES_BYOK = "AI source is Diffusion Studio Cloud. Switch to BYOK in Settings > AI source to use your own keys.";

export class AiSourceStore {
  private value: AiSource;
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
    try {
      const saved = (JSON.parse(readFileSync(path, "utf8")) as { source?: unknown }).source;
      this.value = saved === "byok" ? "byok" : "cloud";
    } catch {
      this.value = "cloud"; // missing or corrupt: the default
    }
  }

  get(): AiSource {
    return this.value;
  }

  async set(source: AiSource): Promise<void> {
    await writeFileAtomic(this.path, JSON.stringify({ source }));
    this.value = source;
  }
}

export function registerAiSourceIpc(
  bridge: Pick<typeof mainBridge, "handle" | "emit">,
  store: AiSourceStore,
  /** The provider of a BYOK job still queued or running, if any. */
  activeByokJob: () => string | null,
  getWindow: () => BrowserWindow | null,
  appUrl: string,
): void {
  const authorize = (event: Parameters<typeof trustedSender>[0]) => {
    if (!trustedSender(event, getWindow()?.webContents as WebContents | undefined, appUrl)) throw new Error("Untrusted AI source request");
  };
  bridge.handle(MAIN_CHANNELS.AI_SOURCE_GET, (request, event) => {
    authorize(event);
    if (request !== undefined) throw new Error("Invalid AI source request");
    return store.get();
  });
  bridge.handle(MAIN_CHANNELS.AI_SOURCE_SET, async (request, event) => {
    authorize(event);
    const source = (request as { source?: unknown } | undefined)?.source;
    if (source !== "cloud" && source !== "byok") throw new Error("Invalid AI source request");
    const provider = activeByokJob();
    if (provider) throw new Error(`A BYOK job is still running (${provider}). Wait for it or cancel it before switching.`);
    await store.set(source);
    bridge.emit(getWindow(), MAIN_CHANNELS.AI_SOURCE_CHANGED, source);
    return source;
  });
}
