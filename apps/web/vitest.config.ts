/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Only the aliases the handler tests load through; the app's Vite config carries the plugins.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@desktop-host": fileURLToPath(new URL("../../packages/desktop-host/src", import.meta.url)),
    },
  },
});
