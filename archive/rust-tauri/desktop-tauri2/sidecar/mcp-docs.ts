/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { lstatSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { INSTRUCTIONS_FILE, instructions } from "../../../packages/desktop-host/src/dapi/docs";

export function mcpInstructions(executable = process.execPath, source = import.meta.dir): string {
  const bin = dirname(executable);
  const contents = dirname(bin);
  const app = dirname(contents);
  const bundled = basename(bin) === "MacOS" && basename(contents) === "Contents" && basename(app).endsWith(".app");
  const docs = bundled ? join(contents, "Resources", "docs")
    : basename(source) === "sidecar" && basename(dirname(source)) === "desktop-tauri2"
      ? resolve(source, "../../../docs")
      : basename(dirname(bin)) === "target" && basename(dirname(dirname(bin))) === "desktop-tauri2"
        ? resolve(bin, "../../../../docs")
        : null;
  if (docs && isAbsolute(docs)) {
    try {
      const file = lstatSync(join(docs, INSTRUCTIONS_FILE));
      if (lstatSync(dirname(docs)).isDirectory() && lstatSync(docs).isDirectory() && file.isFile() && file.size <= 16 * 1024) return instructions(docs);
    } catch {}
  }
  return instructions(null);
}
