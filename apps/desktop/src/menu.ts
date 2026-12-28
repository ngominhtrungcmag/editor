/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { app, dialog, Menu } from "electron";
import type { MenuItemConstructorOptions } from "electron";
import { formatChangelog } from "./changelog";

export function changelogDialogOptions() {
  return {
    type: "info" as const,
    title: "What's New in Orbital Studio",
    message: `Orbital Studio ${app.getVersion()}`,
    detail: formatChangelog(),
    buttons: ["OK"],
  };
}

export function setupAppMenu(openSettings: () => void, openProject: () => void) {
  // The app submenu is a macOS convention. Elsewhere the same role menus sit
  // behind Alt (the window hides the bar) and exist for their accelerators:
  // reload, devtools, zoom, quit.
  const template: MenuItemConstructorOptions[] = []

  if (process.platform === "darwin") {
    template.push({
      label: app.name,
      submenu: [
        { role: "about" },
        {
          label: "What's New…",
          click: () => {
            void dialog.showMessageBox(changelogDialogOptions());
          },
        },
        {
          label: "Settings…",
          accelerator: "CommandOrControl+,",
          click: openSettings,
        },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  } else {
    template.push({
      label: "Settings…",
      accelerator: "CommandOrControl+,",
      click: openSettings,
    });
  }

  template.push(
    {
      label: "File",
      submenu: [
        { label: "Open Project…", accelerator: "CommandOrControl+O", click: openProject },
        { type: "separator" },
        process.platform === "darwin" ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  );

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
