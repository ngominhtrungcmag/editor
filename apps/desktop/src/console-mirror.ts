/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { LogEntry } from "@orbital/dapi";

const MAX_ENTRIES = 2000;
export const LOG_SOURCE_MAX = 1024;

/** A sliced V8 string can keep its entire input alive. Copy only its visible prefix. */
function bounded(text: string, limit: number): string {
  if (text.length <= limit) return text;
  // UTF-16 preserves every JS code unit, even a surrogate split by the cutoff.
  const prefix = Buffer.from(text.slice(0, limit), "utf16le").toString("utf16le");
  return `${prefix}… (${text.length - limit} more chars)`;
}

/** Shared by all renderer documents, including after a window reload. */
export function createConsoleMirror(messageLimit: number) {
  const entries: LogEntry[] = [];
  function pushLog(level: LogEntry["level"], message: string, source: string) {
    entries.push({ ts: Date.now(), level, message: bounded(message, messageLimit), source: bounded(source, LOG_SOURCE_MAX) });
    if (entries.length > MAX_ENTRIES) entries.shift();
  }
  return { entries, pushLog };
}
