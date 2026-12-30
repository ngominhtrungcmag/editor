/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { onCleanup, onMount } from "solid-js";
import { toast } from "somoto";
import { MAIN_CHANNELS, type MemoryStatus } from "@desktop-host/main-channels";
import { mainBridge } from "@/lib/ipc";

const WARNING_ID = "desktop-memory-warning";
const GiB = 1024 ** 3;

export function MemoryWarning() {
  onMount(() => {
    if (!window.desktop) return;

    let lastKind: MemoryStatus["kind"] | undefined;
    let receivedEvent = false;
    let alive = true;
    let releasing = false;
    const release = async () => {
      if (releasing) return;
      releasing = true;
      try {
        const count = await mainBridge.call(MAIN_CHANNELS.MEMORY_RELEASE_IDLE, undefined);
        if (!alive) return;
        if (count) toast.success(count === 1 ? "Released 1 idle project window" : `Released ${count} idle project windows`);
        else toast("No idle project windows to release", { description: "Open editors and projects with pending work were kept." });
      } catch {
        if (alive) toast.error("Could not release idle project windows");
      } finally {
        releasing = false;
      }
    };

    const show = (status: MemoryStatus | null) => {
      if (status?.kind === lastKind) return;
      lastKind = status?.kind;
      if (!status) {
        toast.dismiss(WARNING_ID);
        return;
      }
      const used = (status.orbital / GiB).toFixed(1);
      const total = (status.total / GiB).toFixed(1);
      toast.warning(status.kind === "system" ? "System memory is low" : "High Orbital memory use", {
        id: WARNING_ID,
        duration: Infinity,
        description: `Orbital processes are using about ${used} GiB of ${total} GiB. Release idle projects or close editors you no longer need.`,
        actionButtonStyle: { "font-weight": 600 },
        action: { label: "Release Idle Projects", onClick: release },
        cancel: { label: "Dismiss", onClick: () => {} },
      });
    };

    const unsubscribe = mainBridge.handle(MAIN_CHANNELS.MEMORY_STATUS_CHANGED, (status) => {
      receivedEvent = true;
      show(status);
    });
    void mainBridge.call(MAIN_CHANNELS.MEMORY_STATUS, undefined).then((status) => {
      if (alive && !receivedEvent) show(status);
    }).catch(() => {});
    onCleanup(() => {
      alive = false;
      unsubscribe();
      toast.dismiss(WARNING_ID);
    });
  });
  return null;
}
