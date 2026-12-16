/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createSignal } from "solid-js";
import { invokeTauriMain } from "@/lib/tauri-desktop";
import { trackTauriOperation } from "@/projects/pending";
import type { ExportResult, WritableFileTarget } from "@diffusionstudio/encoder";
import type { StreamTargetChunk } from "mediabunny";

const CHUNK_BYTES = 1024 * 1024;
const MAX_NAME_BYTES = 240;
const EXPORT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const [pendingExports, setPendingExports] = createSignal(0);
export const tauriExportBusy = () => pendingExports() > 0;

type ExportRequests = {
  "export:pick": { name: string };
  "export:write": { id: string; offset: number; base64: string };
  "export:commit": { id: string };
  "export:abort": { id: string };
};

function suggestedName(name: string): string {
  const dot = name.lastIndexOf(".");
  const extension = dot < 0 ? "" : name.slice(dot);
  const stem = (dot < 0 ? name : name.slice(0, dot))
    .replace(/[/\\:\p{Cc}]+/gu, "-")
    .replace(/^[ .]+|[ .]+$/g, "");
  const encoder = new TextEncoder();
  const budget = MAX_NAME_BYTES - encoder.encode(extension).byteLength;
  if (budget <= 0) return name;
  const { read } = encoder.encodeInto(stem, new Uint8Array(budget));
  return `${stem.slice(0, read) || "export"}${extension}`;
}

function encode(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

export function withTauriExport<T extends Pick<ExportResult, "type">>(
  name: string,
  render: (target: WritableFileTarget) => Promise<T>,
): Promise<T | null> {
  setPendingExports((count) => count + 1);
  return trackTauriOperation(async () => {
    const core = window.__TAURI__?.core;
    if (!core) throw new Error("Tauri export is unavailable.");

    const request = async <C extends keyof ExportRequests>(channel: C, data: ExportRequests[C]) => {
      const reply = await invokeTauriMain(core, crypto.randomUUID(), channel, data);
      if (!reply.ok) throw new Error(reply.error);
      return reply.data;
    };

    const selected = await request("export:pick", { name: suggestedName(name) });
    if (selected === null) return null;
    const id = (selected as { id?: unknown } | undefined)?.id;
    if (typeof id !== "string" || !EXPORT_ID.test(id)) throw new Error("Invalid Tauri export ID.");

    let created = false;
    let closed = false;
    let active = true;
    let committed = false;
    const target: WritableFileTarget = {
      async createWritable() {
        if (!active || created) throw new Error("Tauri export stream is unavailable.");
        created = true;
        return new WritableStream<StreamTargetChunk>({
          async write({ type, data, position }) {
            if (type !== "write" || !(data instanceof Uint8Array) || position < 0 ||
              !Number.isSafeInteger(position) || !Number.isSafeInteger(position + data.byteLength)) {
              throw new Error("Invalid Tauri export write.");
            }
            for (let start = 0; start < data.byteLength; start += CHUNK_BYTES) {
              if (!active) throw new Error("Tauri export has ended.");
              await request("export:write", {
                id,
                offset: position + start,
                base64: encode(data.subarray(start, start + CHUNK_BYTES)),
              });
            }
          },
          close() {
            closed = true;
          },
        });
      },
    };

    try {
      const result = await render(target);
      if (result.type === "success") {
        if (!closed) throw new Error("Tauri export stream was not closed.");
        await request("export:commit", { id });
        committed = true;
      }
      return result;
    } finally {
      active = false;
      if (!committed) {
        await request("export:abort", { id }).catch(() => {
          console.warn("Could not discard the staged export.");
        });
      }
    }
  }).finally(() => setPendingExports((count) => count - 1));
}
