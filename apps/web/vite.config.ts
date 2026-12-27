/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { defineConfig, loadEnv } from 'vite'
import solid from 'vite-plugin-solid'
import solidSvg from 'vite-plugin-solid-svg'
import tailwindcss from '@tailwindcss/vite'
import typegpu from 'unplugin-typegpu/vite'
import { resolve } from 'path'
import pkg from '../../package.json'

export default defineConfig(({ mode }) => {
  // Channel packaging passes ORBITAL_VERSION so the renderer shows the same
  // version as the Electron bundle. Development builds still use package.json.
  const appVersion = process.env.ORBITAL_VERSION ?? pkg.version
  const appChannel = process.env.ORBITAL_CHANNEL === 'stable' ? 'stable' : 'beta'

  // The desktop app bundles this build; missing client env would silently ship with auth disabled.
  if (mode === 'desktop') {
    const env = loadEnv(mode, __dirname, '')
    for (const key of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']) {
      if (!env[key]) {
        throw new Error(`${key} is not set. Copy apps/web/.env.example to apps/web/.env before building the desktop app.`)
      }
    }
  }

  return {
    define: {
      APP_VERSION: JSON.stringify(appVersion),
      APP_CHANNEL: JSON.stringify(appChannel),
    },
    plugins: [
      solid(),
      tailwindcss(),
      solidSvg({ defaultAsComponent: true }),
      typegpu(),
      {
        name: 'channel-brand-mark',
        transformIndexHtml(html) {
          return appChannel === 'beta' ? html.replaceAll('/mark.svg', '/mark-beta.png') : html
        },
      },
    ],
    server: {
      port: 5173,
      strictPort: true,
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
      },
      proxy: {
        '/api': {
          target: 'http://localhost:3000',
          changeOrigin: true,
        },
      },
    },
    resolve: {
      alias: {
        "@": resolve(__dirname, "./src"),
        "@desktop-host": resolve(__dirname, "../../packages/desktop-host/src"),
      }
    },
    // Desktop's editor bundle intentionally contains the renderer runtime and ML worker.
    build: {
      chunkSizeWarningLimit: 4096,
      // The desktop build writes outside this package into ../desktop/web.
      // Vite will otherwise preserve old hashed chunks there, increasing the
      // packaged footprint and making stale assets easy to ship.
      emptyOutDir: true,
    },
  }
})
