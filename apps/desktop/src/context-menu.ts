/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { clipboard, Menu, shell } from "electron";
import type { BrowserWindow, MenuItemConstructorOptions } from "electron";
import { externalUrl } from "./external-url";

export type ContextMenuActions = {
  openExternal: (url: string) => void;
  replaceMisspelling: (word: string) => void;
  showDefinitionForSelection: () => void;
  writeClipboard: (text: string) => void;
};

function previewSelection(text: string, maxLength = 24): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1)}…`;
}

export function buildContextMenuTemplate(
  params: Electron.ContextMenuParams,
  actions: ContextMenuActions,
  platform: NodeJS.Platform = process.platform,
): MenuItemConstructorOptions[] {
  const isMac = platform === "darwin";
  const selection = params.selectionText.trim();
  const hasSelection = selection.length > 0;
  const safeLink = params.linkURL ? externalUrl(params.linkURL) : null;
  const template: MenuItemConstructorOptions[] = [];

  if (params.isEditable) {
    if (params.misspelledWord && params.dictionarySuggestions.length > 0) {
      for (const suggestion of params.dictionarySuggestions) {
        template.push({
          label: suggestion,
          click: () => actions.replaceMisspelling(suggestion),
        });
      }
      template.push({ type: "separator" });
    }

    if (isMac && hasSelection) {
      template.push(
        {
          label: `Look Up “${previewSelection(selection)}”`,
          click: () => actions.showDefinitionForSelection(),
        },
        { type: "separator" },
      );
    }

    template.push(
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
    );
    if (isMac) {
      template.push({ role: "pasteAndMatchStyle", enabled: params.editFlags.canPaste });
    }
    template.push({ role: "selectAll", enabled: params.editFlags.canSelectAll });

    if (isMac) {
      template.push(
        { type: "separator" },
        {
          label: "Speech",
          submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }],
        },
      );
      if (hasSelection) {
        template.push({
          role: "shareMenu",
          sharingItem: { texts: [selection] },
        });
      }
      template.push({ role: "services" });
    }

    return template;
  }

  if (params.linkURL) {
    if (safeLink) {
      template.push({
        label: "Open Link",
        click: () => actions.openExternal(safeLink),
      });
    }
    template.push({
      label: "Copy Link",
      click: () => actions.writeClipboard(params.linkURL),
    });
  }

  if (hasSelection) {
    if (template.length > 0) {
      template.push({ type: "separator" });
    }
    if (isMac) {
      template.push(
        {
          label: `Look Up “${previewSelection(selection)}”`,
          click: () => actions.showDefinitionForSelection(),
        },
        { type: "separator" },
      );
    }
    template.push({ role: "copy" });
    if (isMac) {
      template.push(
        { type: "separator" },
        {
          label: "Speech",
          submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }],
        },
        {
          role: "shareMenu",
          sharingItem: { texts: [selection] },
        },
        { role: "services" },
      );
    }
  }

  return template;
}

export function attachContextMenu(window: BrowserWindow): void {
  window.webContents.on("context-menu", (_event, params) => {
    const template = buildContextMenuTemplate(params, {
      openExternal: (url) => void shell.openExternal(url),
      replaceMisspelling: (word) => window.webContents.replaceMisspelling(word),
      showDefinitionForSelection: () => window.webContents.showDefinitionForSelection(),
      writeClipboard: (text) => clipboard.writeText(text),
    });
    if (template.length === 0) return;
    Menu.buildFromTemplate(template).popup({ window });
  });
}
