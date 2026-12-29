/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The app-wide AI source is the billing choice between Diffusion Studio Cloud
// and the user's own keys. Local speech is an independent capability toggle.

import { readFileSync } from "node:fs";
import { writeFileAtomic } from "./atomic";
import { trustedSender } from "./credentials/ipc";
import { MAIN_CHANNELS } from "./main-channels";

import type { BrowserWindow } from "electron";
import type { AiSource } from "./main-channels";
import type { mainBridge } from "./main-manager";

export const BYOK_REFUSES_CLOUD =
  "AI source is BYOK (your own keys), so Diffusion Studio Cloud is off. Use --provider <id>, or switch to Cloud in Settings > AI source.";
export const CLOUD_REFUSES_BYOK = "AI source is Diffusion Studio Cloud. Switch to BYOK in Settings > AI source to use your own keys.";
export const LOCAL_REFUSES_OTHER = "AI source is VoiceStudio local. Switch to BYOK or Cloud in Settings > AI source to use another provider.";

export class AiSourceStore {
  private value: Exclude<AiSource, "voicestudio-local">;
  private localSpeechEnabled: boolean;
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
    try {
      const saved = JSON.parse(readFileSync(path, "utf8")) as { source?: unknown; localSpeechEnabled?: unknown };
      this.value = saved.source === "byok" ? "byok" : "cloud";
      // Migrate the previous radio-option representation to the independent toggle.
      this.localSpeechEnabled = saved.localSpeechEnabled === true || saved.source === "voicestudio-local";
    } catch {
      this.value = "cloud"; // missing or corrupt: the default
      this.localSpeechEnabled = false;
    }
  }

  get(): Exclude<AiSource, "voicestudio-local"> {
    return this.value;
  }

  async set(source: AiSource): Promise<void> {
    if (source === "voicestudio-local") {
      this.localSpeechEnabled = true;
      source = this.value;
    }
    if (source !== "cloud" && source !== "byok") throw new Error("Invalid AI source");
    this.value = source;
    await this.persist();
  }

  getLocalSpeechEnabled(): boolean {
    return this.localSpeechEnabled;
  }

  async setLocalSpeechEnabled(enabled: boolean): Promise<void> {
    this.localSpeechEnabled = enabled;
    await this.persist();
  }

  private async persist(): Promise<void> {
    await writeFileAtomic(this.path, JSON.stringify({ source: this.value, localSpeechEnabled: this.localSpeechEnabled }));
  }
}

export function registerAiSourceIpc(
  bridge: Pick<typeof mainBridge, "handle" | "emit">,
  store: AiSourceStore,
  /** The provider of a BYOK job still queued or running, if any. */
  activeByokJob: () => string | null,
  getWindows: () => BrowserWindow[],
  appUrl: string,
): void {
  const authorize = (event: Parameters<typeof trustedSender>[0]) => {
    if (!getWindows().some((window) => trustedSender(event, window.webContents, appUrl))) throw new Error("Untrusted AI source request");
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
    for (const window of getWindows()) bridge.emit(window, MAIN_CHANNELS.AI_SOURCE_CHANGED, source);
    return source;
  });
  bridge.handle(MAIN_CHANNELS.LOCAL_SPEECH_GET, (request, event) => {
    authorize(event);
    if (request !== undefined) throw new Error("Invalid local speech request");
    return store.getLocalSpeechEnabled();
  });
  bridge.handle(MAIN_CHANNELS.LOCAL_SPEECH_SET, async (request, event) => {
    authorize(event);
    if (typeof request !== "boolean") throw new Error("Invalid local speech request");
    await store.setLocalSpeechEnabled(request);
    for (const window of getWindows()) bridge.emit(window, MAIN_CHANNELS.LOCAL_SPEECH_CHANGED, request);
    return request;
  });
}
