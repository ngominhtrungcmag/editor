/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EncodedAudioPacketSource, EncodedPacket, Mp4OutputFormat, Output, StreamTarget } from "mediabunny";
import { settleTauriOperations } from "@/projects/pending";
import { tauriExportBusy, withTauriExport } from "./tauri-export-save";

const exportId = "18286693-8ac1-4915-8b4a-9b51e70a6c79";
const chunkBytes = 1024 * 1024;
const success = { type: "success" } as const;
const invoke = vi.fn();
const channels = () => invoke.mock.calls.map(([, { request }]) => request.channel);

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (_command, { request: { id, channel } }) => ({
    id, ok: true, data: channel === "export:pick" ? { id: exportId } : null,
  }));
  vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
});
afterEach(() => vi.unstubAllGlobals());

it("bounds IPC writes, preserves offsets and stays pending through commit", async () => {
  const firstWrite = Promise.withResolvers<void>();
  const commit = Promise.withResolvers<void>();
  const writes: { offset: number; bytes: Buffer }[] = [];
  invoke.mockImplementation(async (command, { request: { id, channel, data } }) => {
    expect(command).toBe("main_request");
    if (channel === "export:pick") {
      expect(data).toEqual({ name: "frame.png" });
      return { id, ok: true, data: { id: exportId } };
    }
    if (channel === "export:write") {
      expect(data.id).toBe(exportId);
      writes.push({ offset: data.offset, bytes: Buffer.from(data.base64, "base64") });
      if (writes.length === 1) await firstWrite.promise;
    } else {
      expect(channel).toBe("export:commit");
      expect(data).toEqual({ id: exportId });
      await commit.promise;
    }
    return { id, ok: true, data: null };
  });

  const data = new Uint8Array(chunkBytes + 1).fill(0xff);
  const save = withTauriExport("frame.png", async (target) => {
    const writer = (await target.createWritable()).getWriter();
    await writer.write({ type: "write", position: 0, data });
    await writer.write({ type: "write", position: 4, data: Uint8Array.of(0x80) });
    await writer.close();
    expect(channels()).not.toContain("export:commit");
    return success;
  });
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  firstWrite.resolve();
  await vi.waitFor(() => expect(channels().at(-1)).toBe("export:commit"));
  expect(tauriExportBusy()).toBe(true);
  expect(writes.map(({ offset, bytes }) => [offset, bytes.length])).toEqual([
    [0, chunkBytes], [chunkBytes, 1], [4, 1],
  ]);
  expect(writes[0]!.bytes.equals(Buffer.from(data.subarray(0, chunkBytes)))).toBe(true);
  expect(writes[1]!.bytes[0]).toBe(0xff);
  expect(writes[2]!.bytes[0]).toBe(0x80);

  const drained = vi.fn();
  const drain = settleTauriOperations().then(drained);
  await Promise.resolve();
  expect(drained).not.toHaveBeenCalled();
  commit.resolve();
  await expect(save).resolves.toEqual(success);
  await drain;
  expect(tauriExportBusy()).toBe(false);
});

it("applies Mediabunny's MP4 header rewrite after the first stream flush", async () => {
  const flushBytes = 1024;
  const writes: { offset: number; bytes: Buffer }[] = [];
  let staged = Buffer.alloc(0);
  invoke.mockImplementation(async (_command, { request: { id, channel, data } }) => {
    if (channel === "export:pick") return { id, ok: true, data: { id: exportId } };
    if (channel === "export:write") {
      const bytes = Buffer.from(data.base64, "base64");
      const offset = data.offset as number;
      expect(offset).toBeLessThanOrEqual(staged.length);
      const growth = offset + bytes.length - staged.length;
      if (growth > 0) staged = Buffer.concat([staged, Buffer.alloc(growth)]);
      bytes.copy(staged, offset);
      writes.push({ offset, bytes });
    }
    return { id, ok: true, data: null };
  });

  await expect(withTauriExport("clip.mp4", async (target) => {
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(await target.createWritable(), { chunked: true, chunkSize: flushBytes }),
    });
    const audio = new EncodedAudioPacketSource("pcm-s16");
    output.addAudioTrack(audio);
    await output.start();
    const duration = 1024 / 48000;
    for (let i = 0; i < 40; i++) {
      const packet = new EncodedPacket(new Uint8Array(2048).fill(i), "key", i * duration, duration);
      await audio.add(packet, i === 0 ? {
        decoderConfig: { codec: "pcm-s16", sampleRate: 48000, numberOfChannels: 1 },
      } : undefined);
    }
    await vi.waitFor(() => expect(writes[0]?.bytes.length).toBe(flushBytes));
    await output.finalize();
    expect(channels()).not.toContain("export:commit");
    return success;
  })).resolves.toEqual(success);

  const first = writes[0]!.bytes;
  const mdatOffset = first.readUInt32BE(0);
  expect(first.toString("ascii", mdatOffset + 4, mdatOffset + 8)).toBe("mdat");
  const mdatLength = staged.readUInt32BE(mdatOffset);
  expect(mdatLength).toBeGreaterThan(flushBytes);
  expect(mdatLength).not.toBe(first.readUInt32BE(mdatOffset));
  expect(writes.slice(1).some(({ offset }) => offset === mdatOffset)).toBe(true);
  expect(staged.toString("ascii", mdatOffset + mdatLength + 4, mdatOffset + mdatLength + 8)).toBe("moov");
  expect(channels().at(-1)).toBe("export:commit");
});

it("stops after the native picker is dismissed", async () => {
  invoke.mockImplementationOnce(async (_command, { request: { id } }) => ({ id, ok: true, data: null }));
  const render = vi.fn();
  await expect(withTauriExport("clip.mp4", render)).resolves.toBeNull();
  expect(render).not.toHaveBeenCalled();
  expect(channels()).toEqual(["export:pick"]);
  expect(tauriExportBusy()).toBe(false);
});

it.each([
  ["Trailer: Cut 2.mp4", "Trailer- Cut 2.mp4"],
  [" ..folder/sub\\clip\u0085.png", "folder-sub-clip-.png"],
  ["... .ogg", "export.ogg"],
  [`${"🎬".repeat(70)}.webm`, `${"🎬".repeat(58)}.webm`],
])("sanitizes the native picker suggestion %j", async (name, expected) => {
  invoke.mockImplementationOnce(async (_command, { request: { id } }) => ({ id, ok: true, data: null }));
  await expect(withTauriExport(name, vi.fn())).resolves.toBeNull();
  expect(invoke.mock.calls[0]?.[1].request.data).toEqual({ name: expected });
});

it.each([
  { type: "canceled" },
  { type: "error", error: new Error("Render failed") },
] as const)("aborts a closed stream on a $type result", async (result) => {
  const abort = Promise.withResolvers<void>();
  invoke.mockImplementation(async (_command, { request: { id, channel } }) => {
    if (channel === "export:abort") await abort.promise;
    return { id, ok: true, data: channel === "export:pick" ? { id: exportId } : null };
  });
  const save = withTauriExport("clip.mp4", async (target) => {
    const writer = (await target.createWritable()).getWriter();
    await writer.close();
    return result;
  });
  await vi.waitFor(() => expect(channels()).toEqual(["export:pick", "export:abort"]));
  expect(tauriExportBusy()).toBe(true);
  abort.resolve();
  await expect(save).resolves.toEqual(result);
  expect(tauriExportBusy()).toBe(false);
});

it("rejects a success result before the stream closes and aborts the save", async () => {
  await expect(withTauriExport("clip.mp4", async () => success)).rejects.toThrow("stream was not closed");
  expect(channels()).toEqual(["export:pick", "export:abort"]);
});

it.each(["export:write", "export:commit"])("aborts when native %s fails", async (failure) => {
  invoke.mockImplementation(async (_command, { request: { id, channel } }) => {
    if (channel === failure) return { id, ok: false, error: "Save failed" };
    return { id, ok: true, data: channel === "export:pick" ? { id: exportId } : null };
  });
  await expect(withTauriExport("frame.png", async (target) => {
    const writer = (await target.createWritable()).getWriter();
    await writer.write({ type: "write", position: 0, data: Uint8Array.of(1) });
    await writer.close();
    return success;
  })).rejects.toThrow("Save failed");
  expect(channels().slice(-2)).toEqual([failure, "export:abort"]);
  expect(tauriExportBusy()).toBe(false);
});
