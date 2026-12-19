/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export type * from "../../../packages/desktop-host/src/edit-types";

export interface SourceContext {
  /** Absolute path of the project folder. */
  dir: string;
  /**
   * Called with the project-relative path of every file about to be written
   * and the exact text it is about to hold, so that whatever is watching the
   * folder can tell the write apart from someone else's.
   */
  onWrite?: (file: string, text: string) => void;
}
