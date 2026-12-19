/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { waveformAsset } from "@orbital/runtime";
import { store } from "@/init";
import { resolveAsset } from "../lib/assets";
import { dataUrlToBytes } from "../lib/png";

import type { loadWaveformKernels } from "@orbital/rust-bridge/editor";
import type { ToolHandler } from "../handler";

let kernels: ReturnType<typeof loadWaveformKernels> | undefined;

function getWaveformKernels() {
  try {
    if (store.get<boolean>("experimental.rust.waveform") !== true) return;
  } catch {
    return;
  }
  return kernels ??= import("@orbital/rust-bridge/editor")
    .then(({ loadWaveformKernels }) => loadWaveformKernels())
    .catch(() => undefined);
}

export const waveform: ToolHandler<"waveform"> = async ({ path, start, end, scale }, ctx) => {
  const asset = await resolveAsset(ctx, path);
  const pending = getWaveformKernels();
  const options = pending && await pending;
  const { dataUrl, ...rest } = await waveformAsset(asset, { start, end, scale, ...options });
  return { png: dataUrlToBytes(dataUrl), ...rest };
};
