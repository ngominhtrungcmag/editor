/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { appendFileSync } from "node:fs";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProviderRegistry } from "@diffusionstudio/ai-providers";
import { start } from "../../apps/desktop-tauri2/sidecar/bootstrap.mjs";
import { createByok } from "../../apps/desktop-tauri2/sidecar/byok";
import { BoundProviderRecovery } from "../../apps/desktop-tauri2/sidecar/byok-recovery";
import { falMedia, falUrls, png } from "../../apps/desktop/src/ai-providers/fixtures";

let directory: string;
const runwayTask = "00000000-0000-4000-8000-000000000001";
const writeCheckpoint = BoundProviderRecovery.prototype.write;
let runwayCheckpointAttempts = 0;
BoundProviderRecovery.prototype.write = async function (record) {
  if (record.provider === "runway" && record.ref) {
    const attempt = ++runwayCheckpointAttempts;
    await writeFile(join(directory, `mock-checkpoint-stalled-${attempt}`), "");
    const release = join(directory, `mock-checkpoint-release-${attempt}`);
    while (!await access(release).then(() => true, () => false)) await Bun.sleep(10);
    if (attempt === 1) throw new Error("Mock checkpoint write failed");
  }
  return writeCheckpoint.call(this, record);
};
const registry = createProviderRegistry({
  fetch: async (url, init) => {
    const method = init.method ?? "GET";
    appendFileSync(join(directory, "mock-requests"), method + "\n");
    if (String(url).startsWith("https://api.dev.runwayml.com/v1/")) {
      if (method === "POST") return Response.json({ id: runwayTask });
      if (String(url).endsWith("/tasks/" + runwayTask)) return Response.json({ id: runwayTask, status: "RUNNING" });
      throw new Error("Unexpected Runway route");
    }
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
