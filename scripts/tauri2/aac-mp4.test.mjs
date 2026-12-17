/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { BufferTarget, EncodedAudioPacketSource, EncodedPacket, Output, StreamTarget } from "mediabunny";
import { editAacMoov, tauriAacMp4 } from "./aac-mp4.ts";

for (const [format, sampleRate, frames, streamed] of [
  ["mp4", 48000, 24000, true],
  ["mov", 44100, 30870, false],
]) {
  test(`keeps all AAC access units and trims their presentation in ${format}`, async () => {
    const storage = new Uint8Array(64 * 1024);
    let length = 0;
    let closed = false;
    const { target: file, format: container, finish } = tauriAacMp4(format, streamed ? {
      async createWritable() {
        return new WritableStream({
          write({ position, data }) {
            storage.set(data, position);
            length = Math.max(length, position + data.length);
          },
          close() { closed = true; },
        });
      },
    } : undefined, sampleRate, frames);
    const target = file ? new StreamTarget(await file.createWritable()) : new BufferTarget();
    const output = new Output({ format: container, target });
    const audio = new EncodedAudioPacketSource("aac");
    output.addAudioTrack(audio);
    await output.start();
    const config = {
      decoderConfig: {
        codec: "mp4a.40.2", sampleRate, numberOfChannels: 2,
        description: new Uint8Array(sampleRate === 48000 ? [0x11, 0x90] : [0x12, 0x10]),
      },
    };
    const packetCount = Math.ceil((frames + 3136) / 1024);
    const accessUnit = new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]);
    for (let i = 0; i < packetCount; i++) {
      await audio.add(new EncodedPacket(accessUnit, "key", i * 1024 / sampleRate, 1024 / sampleRate), i ? undefined : config);
    }
    await output.finalize();
    assert.equal(closed, streamed);
    const original = streamed ? undefined : Buffer.from(target.buffer);
    const result = streamed ? Buffer.from(storage.subarray(0, length)) :
      Buffer.from(await finish(new Blob([original])).arrayBuffer());
    const mdat = result.indexOf("mdat") - 4;
    assert.ok(mdat >= 0);
    const moov = result.indexOf("moov") - 4;
    assert.equal(moov + result.readUInt32BE(moov), result.length);
    assert.equal(mdat + result.readUInt32BE(mdat), moov);
    if (original) assert.deepEqual(result.subarray(0, moov), original.subarray(0, moov));
    const list = result.indexOf("elst");
    assert.ok(list > moov);
    assert.equal(result.readBigInt64BE(list + 20), 3136n);
    const movieScale = result.readUInt32BE(result.indexOf("mvhd") + 16);
    assert.equal(result.readBigUInt64BE(list + 12), BigInt(Math.round(frames * movieScale / sampleRate)));
    assert.equal(result.readUInt32BE(result.indexOf("stsz") + 12), packetCount);
    assert.equal(editAacMoov(result.subarray(moov), sampleRate, frames), undefined);
    if (original) assert.equal(editAacMoov(original.subarray(moov), sampleRate, frames + 1024), undefined);
  });
}
