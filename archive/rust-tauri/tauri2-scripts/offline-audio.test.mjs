/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { EncodedAudioPacketSource, EncodedPacket, EncodedVideoPacketSource, Output, StreamTarget, WebMOutputFormat } from "mediabunny";
import { offlineAudioStream } from "./offline-audio.ts";

function context(length = 1024, channels = 2) {
  const sampleRate = 8000;
  const steps = [];
  const rendered = Promise.withResolvers();
  const sampleAt = (frame, channel) => frame + channel * length;
  let frame = 0;
  let pause;
  let nextFrame = 0;
  const advance = () => {
    if (pause) {
      const next = pause;
      pause = undefined;
      frame = nextFrame;
      next();
    } else {
      rendered.resolve({
        length,
        getChannelData: (channel) => Float32Array.from({ length }, (_, i) => sampleAt(i, channel)),
      });
    }
  };
  return {
    sampleRate,
    length,
    state: "suspended",
    get currentTime() { return frame / sampleRate; },
    steps,
    sampleAt,
    rendered: rendered.promise,
    createBuffer(numberOfChannels, frames) {
      assert.equal(numberOfChannels, channels);
      const planes = new Array(channels);
      return {
        length: frames,
        copyToChannel(samples, channel) {
          assert.equal(samples.length, frames);
          planes[channel] = samples.slice();
        },
        getChannelData: (channel) => planes[channel],
      };
    },
    suspend(seconds) {
      nextFrame = Math.ceil(seconds * sampleRate / 128) * 128;
      assert.ok(nextFrame < length);
      steps.push(["suspend", nextFrame]);
      return new Promise((resolve) => { pause = resolve; });
    },
    startRendering() {
      steps.push(["start"]);
      advance();
      return rendered.promise;
    },
    async resume() {
      steps.push(["resume"]);
      advance();
    },
  };
}

test("streams contiguous, bounded stereo chunks and preserves the final partial quantum", async () => {
  const audio = context(10_019);
  let written = 0;
  const stream = offlineAudioStream(audio, 2, async (chunk) => {
    assert.ok(chunk.length <= 4096);
    for (let channel = 0; channel < 2; channel++) {
      chunk.getChannelData(channel).forEach((sample, frame) => {
        assert.equal(sample, audio.sampleAt(written + frame, channel));
      });
    }
    written += chunk.length;
  });
  await stream.advance(0.001);
  await stream.advance(0.020);
  await stream.advance(0.021);
  await stream.advance(1);
  await stream.advance(audio.length / audio.sampleRate);
  assert.equal(written, 0);
  await stream.complete();
  await stream.writeThrough(0.02);
  assert.equal(written, 160);
  await stream.writeThrough(Infinity);
  assert.equal(written, audio.length);
  assert.deepEqual(audio.steps, [
    ["suspend", 128], ["start"],
    ["suspend", 7936], ["resume"], ["suspend", 9984], ["resume"], ["resume"],
  ]);
});

test("finishes short clips and releases a canceled render", async () => {
  const short = context(35);
  const chunks = [];
  const shortStream = offlineAudioStream(short, 2, async (chunk) => { chunks.push(chunk.length); });
  await shortStream.advance(35 / short.sampleRate);
  await shortStream.complete();
  await shortStream.writeThrough(Infinity);
  assert.deepEqual(chunks, [35]);
  assert.deepEqual(short.steps, [["start"]]);

  const interrupted = context();
  const stream = offlineAudioStream(interrupted, 2, async () => {});
  await stream.advance(0.02);
  stream.dispose();
  await interrupted.rendered;
  assert.deepEqual(interrupted.steps, [["suspend", 128], ["start"], ["resume"]]);
});

test("the WebM muxer writes video throughout a long interleaved export", async () => {
  const frames = 600;
  const samplesPerFrame = 256;
  const offline = context(frames * samplesPerFrame, 1);
  let videoBytesWritten = 0;
  const videoPayload = new Uint8Array(1024).fill(237);
  const output = new Output({
    format: new WebMOutputFormat(),
    target: new StreamTarget(new WritableStream({
      write({ data }) {
        videoBytesWritten += data.filter((byte) => byte === 237).length;
      },
    })),
  });
  const video = new EncodedVideoPacketSource("vp8");
  const audio = new EncodedAudioPacketSource("opus");
  output.addVideoTrack(video);
  output.addAudioTrack(audio);
  let written = 0;
  const stream = offlineAudioStream(offline, 1, async (chunk) => {
    await audio.add(new EncodedPacket(Uint8Array.of(248, 255, 254), "key",
      written / offline.sampleRate, chunk.length / offline.sampleRate), {
      decoderConfig: { codec: "opus", numberOfChannels: 1, sampleRate: offline.sampleRate },
    });
    written += chunk.length;
  });
  await output.start();
  await stream.complete();
  const frameDuration = samplesPerFrame / offline.sampleRate;
  for (let i = 0; i < frames; i++) {
    await video.add(new EncodedPacket(videoPayload, "key", i * frameDuration, frameDuration), {
      decoderConfig: { codec: "vp8", codedWidth: 16, codedHeight: 16 },
    });
    await stream.writeThrough((i + 1) * frameDuration);
    assert.ok(videoBytesWritten >= (i - 1) * videoPayload.length, "video packet queue grows during export");
  }
  await stream.writeThrough(Infinity);
  await output.finalize();
  assert.equal(written, offline.length);
  assert.ok(videoBytesWritten >= frames * videoPayload.length);
});

test("fractional frame boundaries retain the final sample after a failed write and a fresh export", async () => {
  const fps = 30000 / 1001;
  const frames = 2;
  const rate = 8000;
  const length = Math.ceil(frames * rate / fps);
  const failed = context(length, 1);
  const broken = offlineAudioStream(failed, 1, async () => { throw new Error("disk full"); });
  await broken.complete();
  await assert.rejects(broken.writeThrough(Infinity), /disk full/);
  broken.dispose();

  const audio = context(length, 1);
  const chunks = [];
  const retry = offlineAudioStream(audio, 1, async (chunk) => chunks.push(...chunk.getChannelData(0)));
  for (let frame = 1; frame <= frames; frame++) await retry.advance(frame / fps);
  await retry.complete();
  for (let frame = 1; frame <= frames; frame++) await retry.writeThrough(frame / fps);
  assert.equal(chunks.length, Math.floor(frames * rate / fps));
  await retry.writeThrough(Infinity);
  assert.deepEqual(chunks, Array.from({ length }, (_, i) => i));
});

test("emits only complete AAC blocks until the final PCM drain", async () => {
  const audio = context(4111);
  const frames = [];
  let written = 0;
  const stream = offlineAudioStream(audio, 2, async (chunk) => {
    frames.push(chunk.length);
    assert.equal(chunk.getChannelData(0)[0], written);
    written += chunk.length;
  }, 1024);
  await stream.complete();
  await stream.writeThrough(0.2);
  assert.deepEqual(frames, [1024]);
  await stream.writeThrough(100);
  assert.deepEqual(frames, [1024, 1024, 1024, 1024]);
  await stream.writeThrough(Infinity);
  assert.deepEqual(frames, [1024, 1024, 1024, 1024, 15]);
  assert.equal(written, audio.length);
});
