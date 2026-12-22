/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createEffect } from "solid-js";
import { useLocation } from "@solidjs/router";
import { store } from "@/init";
import { legacyGuestDashboardView } from "@/lib/desktop";

const ROUTE_KEY = "last-route.v2";
const LEGACY_DASHBOARD_KEY = "last-legacy-dashboard.v1";

// Query params that trigger one-shot UI (dialogs) and must not replay on relaunch.
const TRANSIENT_PARAMS = ["checkout"];

function sanitizeRoute(route: string): string | null {
  if (!route || route.startsWith("/auth/")) return null;

  const [path = "/", query = ""] = route.split("?");
  const params = new URLSearchParams(query);

  for (const param of TRANSIENT_PARAMS) {
    params.delete(param);
  }

  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

/**
 * Restore a desktop launch route before the router mounts. Legacy restores
 * only a guest-safe dashboard view. Electron also remembers project routes.
 */
export function restoreLastRoute() {
  if (window.location.hash) return;
  if (window.__LEGACY__) {
    // Native project handoff owns the entire session URL.
    if (new URLSearchParams(window.location.search).has("session")) return;
    try {
      const saved = store.get<unknown>(LEGACY_DASHBOARD_KEY);
      if (typeof saved === "string" && legacyGuestDashboardView(saved) === saved) {
        window.location.hash = `/?dashboard=${saved}`;
      }
    } catch {
      // Malformed or unavailable storage leaves the default dashboard in place.
    }
    return;
  }
  const saved = store.get<string>(ROUTE_KEY);
  if (saved) window.location.hash = saved;
}

/**
 * Keeps the saved route in sync with router navigation. HashRouter navigates
 * via pushState, which fires no hashchange event, so this has to live inside
 * the router tree. Desktop only.
 */
export function PersistRoute() {
  const location = useLocation();

  createEffect(() => {
    if (!window.desktop) return;
    if (window.__LEGACY__) {
      const path = location.pathname;
      const views = path === "/" ? new URLSearchParams(location.search).getAll("dashboard") : [];
      const requestedView = views.length === 1 ? views[0] : undefined;
      const view = path.startsWith("/projects/") ? "projects"
        : path === "/" ? (requestedView === "ai-providers" ? "settings" : legacyGuestDashboardView(requestedView))
        : null;
      if (view) {
        try {
          store.set(LEGACY_DASHBOARD_KEY, view);
        } catch {
          // The dashboard can still be used without route storage.
        }
      }
      return;
    }
    const route = sanitizeRoute(location.pathname + location.search);
    if (route) {
      store.set(ROUTE_KEY, route);
    }
  });

  return null;
}
