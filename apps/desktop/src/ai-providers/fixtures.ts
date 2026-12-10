/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const KEY = "sk-test-secret-key-12345";
export const wav = Buffer.from(
  "524946462600000057415645666d74201000000001000100c05d000080bb00000200100064617461020000000000",
  "hex",
);
export const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/hWQAAAAASUVORK5CYII=",
  "base64",
);
const queue = "https://queue.fal.run/fal-ai/flux-2/requests/example-id";
export const falUrls = { request_id: "example-id", status_url: `${queue}/status`, response_url: queue, cancel_url: `${queue}/cancel` };
export const falMedia = "https://v3b.fal.media/files/example/image.png";
export const googleOk = () => Response.json({ steps: [{ type: "model_output", content: [{ type: "audio", data: wav.toString("base64") }] }] });
