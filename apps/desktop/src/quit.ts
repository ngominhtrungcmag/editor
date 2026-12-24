/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Asks before the app quits, since quitting also ends the agents' access to it.
// The question is the editor's own dialog while its window is out; a native one
// when there is no window to ask in, or its page does not answer.

import { app, autoUpdater, dialog } from "electron";

import { MAIN_CHANNELS } from "./main-channels";
import { mainBridge } from "./main-manager";
import type { WindowHost } from "./window-host";

/** Longest the page may take to put its dialog up before the native one is used. */
const SHOWN_TIMEOUT = 1500;

export class QuitGuard {
  private readonly windows: Pick<WindowHost, "visible" | "show" | "current">;
  private allowed = false;
  private asking = false;
  private onShown: (() => void) | null = null;

  constructor(windows: Pick<WindowHost, "visible" | "show" | "current">) {
    this.windows = windows;
    // First in line: the other listeners skip a quit that is already prevented.
    app.prependListener("before-quit", (event) => {
      if (this.allowed || !app.isReady()) return;
      event.preventDefault();
      void this.ask();
    });
    autoUpdater.on("before-quit-for-update", () => this.allow());
    mainBridge.handle(MAIN_CHANNELS.APP_QUIT_SHOWN, () => this.onShown?.());
    mainBridge.handle(MAIN_CHANNELS.APP_QUIT, () => this.quit());
  }

  /** Lets the next quit through unasked: the system is shutting down, or an update installs. */
  allow(): void {
    this.allowed = true;
  }

  /** Quits without asking. */
  quit(): void {
    this.allow();
    app.quit();
  }

  private async ask(): Promise<void> {
    if (this.asking) return;
    this.asking = true;
    try {
      if (this.windows.visible() && (await this.askInWindow())) return;
      if (process.platform === "darwin") app.focus({ steal: true });
      const { response } = await dialog.showMessageBox({
        type: "question",
        message: `Quit ${app.name}?`,
        detail: "Quitting will close the app and stop any exports or agents still working. To continue, reopen the app.",
        buttons: ["Quit", "Cancel"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) this.quit();
    } finally {
      this.asking = false;
    }
  }

  /** Whether the page put its dialog up; its Quit button comes back as APP_QUIT. */
  private async askInWindow(): Promise<boolean> {
    await this.windows.show();
    return new Promise((resolve) => {
      const settle = (shown: boolean) => {
        clearTimeout(timeout);
        this.onShown = null;
        resolve(shown);
      };
      const timeout = setTimeout(() => settle(false), SHOWN_TIMEOUT);
      this.onShown = () => settle(true);
      mainBridge.emit(this.windows.current(), MAIN_CHANNELS.APP_QUIT_REQUESTED, { name: app.name });
    });
  }
}
