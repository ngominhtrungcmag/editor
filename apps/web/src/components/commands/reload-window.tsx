/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { onCleanup, onMount } from "solid-js";
import { toast } from "somoto";
import { useCommand } from "@/context/commands";
import { isLegacyDesktop } from "@/projects/host";
import { drainLegacyProject, withLegacyProjectTransition } from "@/projects/pending";

/** Loads the window again, for when it is stuck; the project reopens from disk. */
export function ReloadWindowCommand() {
  const run = () => {
    if (!isLegacyDesktop()) {
      window.location.reload();
      return;
    }
    void withLegacyProjectTransition(async () => {
      await drainLegacyProject();
      window.location.reload();
    }).catch((error) => toast.error("Could not reload app", { description: String(error) }));
  };

  useCommand({
    id: "reload-window",
    title: "Force reload app",
    group: "View",
    icon: "reload",
    keywords: ["refresh", "restart"],
    shortcut: ["⇧", "⌘", "R"],
    order: 1,
    run,
  });

  onMount(() => window.addEventListener("legacy-reload-requested", run));
  onCleanup(() => window.removeEventListener("legacy-reload-requested", run));
  return null;
}
