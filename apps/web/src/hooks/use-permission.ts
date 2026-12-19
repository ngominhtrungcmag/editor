/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { onCleanup, onMount, createSignal } from "solid-js";

export type PermissionState = "granted" | "denied" | "prompt" | "unsupported";

function fallbackPermissionState(name: string): PermissionState | undefined {
  if (name === "clipboard-read") {
    return typeof navigator.clipboard?.readText === "function" ? "granted" : "unsupported";
  }
  if (name === "local-fonts") {
    return typeof window.queryLocalFonts === "function" ? "prompt" : "unsupported";
  }
  if (name === "persistent-storage") {
    return typeof navigator.storage?.persist === "function" || !!window.chrome ? "granted" : "unsupported";
  }
}

export function usePermissionState(name: string) {
  const [state, setState] = createSignal<PermissionState>("prompt");
  let status: PermissionStatus | null = null;
  const readState = () => {
    if (status) setState(status.state as PermissionState);
  };
  const handleChange = readState;

  onMount(async () => {
    if (name === "notifications" && typeof Notification !== "undefined" && Notification.permission === "denied") {
      setState("denied");
      return;
    }
    if (!navigator.permissions?.query) {
      setState("unsupported");
      return;
    }
    try {
      status = await navigator.permissions.query({ name: name as PermissionName });
      setState(status.state as PermissionState);
      status.addEventListener("change", handleChange);
    } catch {
      setState(fallbackPermissionState(name) ?? "unsupported");
    }
    // WebViews can update a permission outside PermissionStatus' change event.
    document.addEventListener("visibilitychange", readState);
  });

  onCleanup(() => {
    status?.removeEventListener("change", handleChange);
    document.removeEventListener("visibilitychange", readState);
  });

  return state;
}
