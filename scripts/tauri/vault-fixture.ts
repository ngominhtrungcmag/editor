/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createProviderRegistry } from "@diffusionstudio/ai-providers";
import { start } from "../../apps/desktop-tauri/sidecar/bootstrap.mjs";
import { createByok } from "../../apps/desktop-tauri/sidecar/byok";
import { falMedia, falUrls, png } from "../../apps/desktop/src/ai-providers/fixtures";

let directory: string;
const registry = createProviderRegistry({
  fetch: async (url, init) => {
    const method = init.method ?? "GET";
    appendFileSync(join(directory, "mock-requests"), method + "\n");
    if (String(url).startsWith("https://generativelanguage.googleapis.com/")) {
      return Response.json({ name: "models/" + String(url).split("/").at(-1) });
    }
    if (method === "POST") {
      const body = JSON.parse(String(init.body));
      if (body.prompt === "lose-response") process.exit(81);
      return Response.json(falUrls);
    }
    if (method === "PUT" && String(url) === falUrls.cancel_url) return new Response(null);
    if (String(url) === falUrls.status_url) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 1500);
        init.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal?.reason);
        }, { once: true });
      });
      return Response.json({ status: "COMPLETED" });
    }
    if (String(url) === falUrls.response_url) return Response.json({ images: [{ url: falMedia, content_type: "image/png" }] });
    if (String(url) === falMedia) return new Response(png);
    throw new Error("Unexpected mock route");
  },
});
const byok = createByok(registry);
start(undefined, (_method: string, params, callHost) => {
  directory = params.directory;
  return byok(params, callHost);
});
