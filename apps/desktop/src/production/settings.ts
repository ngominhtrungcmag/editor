/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { writeFileAtomic } from "../atomic";
import { trustedSender } from "../credentials/ipc";
import { MAIN_CHANNELS } from "../main-channels";

import type { BrowserWindow } from "electron";
import type { mainBridge } from "../main-manager";

export class ProductionSettings {
  private enabled = true;
  private pending = Promise.resolve();
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
    try {
      const saved = JSON.parse(readFileSync(path, "utf8")) as { enabled?: unknown } | null;
      this.enabled = saved?.enabled !== false;
    } catch {
      // Missing or corrupt settings leave the harness enabled.
    }
  }

  get(): boolean {
    return this.enabled;
  }

  set(enabled: boolean): Promise<void> {
    // Serialize saves from different windows and publish only what reached disk.
    const save = this.pending.then(async () => {
      await mkdir(dirname(this.path), { recursive: true });
      await writeFileAtomic(this.path, JSON.stringify({ enabled }));
      this.enabled = enabled;
    });
    this.pending = save.catch(() => {});
    return save;
  }
}

export function registerProductionSettingsIpc(
  bridge: Pick<typeof mainBridge, "handle" | "emit">,
  settings: ProductionSettings,
  getWindows: () => BrowserWindow[],
  appUrl: string,
): void {
  const authorize = (event: Parameters<typeof trustedSender>[0]) => {
    if (!getWindows().some((window) => trustedSender(event, window.webContents, appUrl))) throw new Error("Untrusted film harness request");
  };
  bridge.handle(MAIN_CHANNELS.PRODUCTION_ENABLED_GET, (request, event) => {
    authorize(event);
    if (request !== undefined) throw new Error("Invalid film harness request");
    return settings.get();
  });
  bridge.handle(MAIN_CHANNELS.PRODUCTION_ENABLED_SET, async (request, event) => {
    authorize(event);
    if (typeof request !== "boolean") throw new Error("Invalid film harness request");
    await settings.set(request);
    for (const window of getWindows()) bridge.emit(window, MAIN_CHANNELS.PRODUCTION_ENABLED_CHANGED, request);
    return request;
  });
}
