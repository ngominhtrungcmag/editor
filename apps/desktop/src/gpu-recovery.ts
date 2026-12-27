/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Return the arguments for the one-time software-rendered startup retry.
 * Electron's executable path is not part of `app.relaunch({ args })` args.
 */
export function gpuFallbackArgs(argv: readonly string[]): string[] | null {
  if (argv.some((arg) => arg === "--disable-gpu" || arg === "--gpu-fallback")) return null;

  return [
    ...argv.filter((arg) => arg !== "--gpu-fallback"),
    "--disable-gpu",
    "--gpu-fallback",
  ];
}

export function isUnexpectedChildProcessExit(reason: string): boolean {
  return reason !== "clean-exit";
}
