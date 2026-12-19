/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from "vitest";
import { tauriGuestDashboardView } from "@/lib/tauri-desktop";

it.each(["agents", "mcp", "settings", "account", "billing", "ai-credits"])(
  "requires user navigation before mounting sensitive guest dashboard content for %s",
  (view) => {
    expect(tauriGuestDashboardView(view)).toBe(view === "settings" ? "settings" : null);
  },
);

it("allows the local MCP settings after explicit dashboard navigation", () => {
  expect(tauriGuestDashboardView("mcp", true)).toBe("mcp");
});
