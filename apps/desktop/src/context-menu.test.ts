/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";
import { buildContextMenuTemplate, type ContextMenuActions } from "./context-menu";

function makeParams(overrides: Partial<Electron.ContextMenuParams> = {}): Electron.ContextMenuParams {
  return {
    x: 0,
    y: 0,
    frame: null,
    linkURL: "",
    linkText: "",
    pageURL: "",
    frameURL: "",
    srcURL: "",
    mediaType: "none",
    hasImageContents: false,
    isEditable: false,
    selectionText: "",
    titleText: "",
    altText: "",
    suggestedFilename: "",
    selectionRect: { x: 0, y: 0, width: 0, height: 0 },
    selectionStartOffset: 0,
    referrerPolicy: { url: "", policy: "no-referrer" },
    misspelledWord: "",
    dictionarySuggestions: [],
    frameCharset: "utf-8",
    formControlType: "none",
    spellcheckEnabled: false,
    menuSourceType: "mouse",
    mediaFlags: {
      inError: false,
      isPaused: false,
      isMuted: false,
      hasAudio: false,
      isLooping: false,
      canLoop: false,
      isControlsVisible: false,
      canToggleControls: false,
      canPrint: false,
      canSave: false,
      canShowPictureInPicture: false,
      isShowingPictureInPicture: false,
      canRotate: false,
    },
    editFlags: {
      canUndo: false,
      canRedo: false,
      canCut: false,
      canCopy: false,
      canPaste: false,
      canDelete: false,
      canSelectAll: false,
      canEditRichly: false,
    },
    ...overrides,
  };
}

function makeActions(): ContextMenuActions {
  return {
    openExternal: vi.fn(),
    replaceMisspelling: vi.fn(),
    showDefinitionForSelection: vi.fn(),
    writeClipboard: vi.fn(),
  };
}

describe("buildContextMenuTemplate", () => {
  it("builds Look Up, Copy, Speech, Share, and Services for selected text on macOS", () => {
    const actions = makeActions();
    const template = buildContextMenuTemplate(
      makeParams({ selectionText: "hello world" }),
      actions,
      "darwin",
    );

    expect(template.map((item) => item.label ?? item.role ?? item.type)).toEqual([
      "Look Up “hello world”",
      "separator",
      "copy",
      "separator",
      "Speech",
      "shareMenu",
      "services",
    ]);

    template[0]?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    expect(actions.showDefinitionForSelection).toHaveBeenCalledOnce();
  });

  it("builds Copy only for selected text on Windows", () => {
    const template = buildContextMenuTemplate(
      makeParams({ selectionText: "hello world" }),
      makeActions(),
      "win32",
    );

    expect(template.map((item) => item.label ?? item.role ?? item.type)).toEqual(["copy"]);
  });

  it("builds spelling, Look Up, edit roles, Speech, Share, and Services for editable fields on macOS", () => {
    const actions = makeActions();
    const template = buildContextMenuTemplate(
      makeParams({
        isEditable: true,
        selectionText: "teh",
        misspelledWord: "teh",
        dictionarySuggestions: ["the"],
        editFlags: {
          canUndo: false,
          canRedo: false,
          canCut: true,
          canCopy: true,
          canPaste: true,
          canDelete: false,
          canSelectAll: true,
          canEditRichly: false,
        },
      }),
      actions,
      "darwin",
    );

    expect(template.map((item) => item.label ?? item.role ?? item.type)).toEqual([
      "the",
      "separator",
      "Look Up “teh”",
      "separator",
      "cut",
      "copy",
      "paste",
      "pasteAndMatchStyle",
      "selectAll",
      "separator",
      "Speech",
      "shareMenu",
      "services",
    ]);

    template[0]?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    expect(actions.replaceMisspelling).toHaveBeenCalledWith("the");
  });

  it("offers Open Link only for safe external URLs and keeps Copy Link", () => {
    const safeActions = makeActions();
    const safeTemplate = buildContextMenuTemplate(
      makeParams({ linkURL: "https://example.com" }),
      safeActions,
      "darwin",
    );
    expect(safeTemplate.map((item) => item.label)).toEqual(["Open Link", "Copy Link"]);
    safeTemplate[0]?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    expect(safeActions.openExternal).toHaveBeenCalledWith("https://example.com");

    const unsafeActions = makeActions();
    const unsafeTemplate = buildContextMenuTemplate(
      makeParams({ linkURL: "file:///etc/passwd" }),
      unsafeActions,
      "darwin",
    );
    expect(unsafeTemplate.map((item) => item.label)).toEqual(["Copy Link"]);
    unsafeTemplate[0]?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    expect(unsafeActions.writeClipboard).toHaveBeenCalledWith("file:///etc/passwd");
  });

  it("returns an empty template when there is no selection, link, or editable target", () => {
    expect(buildContextMenuTemplate(makeParams(), makeActions(), "darwin")).toEqual([]);
  });
});
