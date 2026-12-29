/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Squirrel.Windows starts the app once for each install, update, and
// uninstall, with a `--squirrel-*` flag as the only argument, and expects it
// to do its housekeeping and exit. That is the moment the Start Menu
// shortcut is created and removed (through Squirrel's own Update.exe, one
// folder up from the versioned app folder), where the `diffusion`/`dapi`
// shims are pointed at the new version and taken away again, and where the
// agents' MCP entries are taken out of their configs so no agent is left
// calling an app that is gone.
// `--squirrel-firstrun` is the ordinary first launch and is not an event.

import { app } from "electron";
import { execFileSync, spawn } from "node:child_process";
import { basename, resolve } from "node:path";

import { removeShim, removeShimFromPath, writeShim } from "./cli-windows";
import { AGENT_TARGETS } from "./mcp-config";
import { applyMcp } from "./mcp-install";
import { channelFromVersion, type OrbitalChannel } from "./channel";

function registry(...args: string[]): string {
  return execFileSync("reg.exe", args, { windowsHide: true, encoding: "utf8", stdio: "pipe" });
}

/** Register per user. Never replace another handler or touch Explorer's UserChoice. */
export function registerProjectType(channel: OrbitalChannel, exe: string, remove: boolean, reg = registry): void {
  const classes = "HKCU\\Software\\Classes";
  const ext = `${classes}\\.orbital`;
  const id = channel === "beta" ? "OrbitalStudioBeta.Project" : "OrbitalStudio.Project";
  const key = `${classes}\\${id}`;
  let current = "";
  try {
    current = reg("query", ext, "/ve").match(/REG_SZ\s+([^\r\n]+)/)?.[1]?.trim() ?? "";
  } catch { /* No association yet. */ }
  if (remove) {
    if (current === id) reg("delete", ext, "/ve", "/f");
    reg("delete", `${ext}\\OpenWithProgids`, "/v", id, "/f");
    reg("delete", key, "/f");
    return;
  }
  reg("add", key, "/ve", "/d", "Orbital Studio Project", "/f");
  reg("add", `${key}\\DefaultIcon`, "/ve", "/d", `"${exe}",0`, "/f");
  reg("add", `${key}\\shell\\open\\command`, "/ve", "/d", `"${exe}" "%1"`, "/f");
  reg("add", `${ext}\\OpenWithProgids`, "/v", id, "/t", "REG_NONE", "/f");
  if (!current) reg("add", ext, "/ve", "/d", id, "/f");
}

const EVENTS = new Set(["--squirrel-install", "--squirrel-updated", "--squirrel-uninstall", "--squirrel-obsolete"]);

/** The `--squirrel-*` event this launch is, or null when it is a real launch. */
export function squirrelEvent(argv: string[] = process.argv, platform: string = process.platform): string | null {
  if (platform !== "win32") return null;
  const flag = argv[1];
  return flag && EVENTS.has(flag) ? flag : null;
}

/** Runs Update.exe with `args` and quits once it is done. Quits at once if it cannot be started. */
function updateExe(args: string[]): void {
  const exe = resolve(process.execPath, "..", "..", "Update.exe");
  let child;
  try {
    child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: true });
  } catch {
    app.quit();
    return;
  }
  child.on("error", () => app.quit());
  child.on("close", () => app.quit());
}

/**
 * Handles a Squirrel event launch. Returns true when this launch was one —
 * the caller must then not open a window or start any service; the app
 * quits by itself once the housekeeping is done.
 */
export function handleSquirrelEvent(): boolean {
  const event = squirrelEvent();
  if (!event) return false;

  const target = basename(process.execPath);
  if (event !== "--squirrel-obsolete") {
    try {
      registerProjectType(channelFromVersion(app.getVersion()), process.execPath, event === "--squirrel-uninstall");
    } catch (error) {
      console.warn("Could not update the .orbital file association", error);
    }
  }
  switch (event) {
    case "--squirrel-install":
    case "--squirrel-updated":
      writeShim()
        .catch(() => { })
        .then(() => updateExe(["--createShortcut", target]));
      break;
    case "--squirrel-uninstall":
      try {
        applyMcp({ add: [], remove: AGENT_TARGETS.map((target) => target.id) });
      } catch {/* best effort */ }

      removeShimFromPath()
        .catch(() => { })
        .then(() => removeShim())
        .catch(() => { })
        .then(() => updateExe(["--removeShortcut", target]));
      break;
    default:
      // --squirrel-obsolete: the version being replaced gets a last word; we have none.
      app.quit();
  }
  return true;
}
