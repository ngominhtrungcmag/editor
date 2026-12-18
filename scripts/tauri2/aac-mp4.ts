/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { MovOutputFormat, Mp4OutputFormat } from "mediabunny";
import type { WritableFileTarget } from "../../packages/encoder/src/types";

// WebKit's macOS AAC-LC encoder primes with 2112 samples and suppresses
// audio at the start of the first PCM block. Supply a silent block first.
// Keep every access unit for decoder pre-roll, and edit the presentation
// window to skip that block and the encoder's priming and final padding.
export const AAC_BLOCK_FRAMES = 1024;
const MEDIA_START = 2112 + AAC_BLOCK_FRAMES;
const BOX_HEADER = 8;
type Box = { start: number; end: number; type: string };

function boxes(view: DataView, start: number, end: number): Box[] {
  const result: Box[] = [];
  while (start < end) {
    if (end - start < BOX_HEADER) throw new Error("Incomplete MP4 box.");
    const size = view.getUint32(start);
    if (size < BOX_HEADER || size > end - start) throw new Error("Unexpected MP4 box size.");
    const type = String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + start + 4, 4));
    result.push({ start, end: start + size, type });
    start += size;
  }
  return result;
}

function durationField(view: DataView, box: Box, track = false) {
  const version = view.getUint8(box.start + 8);
  if (version !== 0 && version !== 1) throw new Error("Unexpected MP4 header version.");
  const position = box.start + (version === 1 ? 32 : 24) + (track ? 4 : 0);
  if (position + (version === 1 ? 8 : 4) > box.end) throw new Error("Incomplete MP4 duration.");
  return {
    position,
    get: () => version === 1 ? Number(view.getBigUint64(position)) : view.getUint32(position),
    set: (value: number) => version === 1
      ? view.setBigUint64(position, BigInt(value))
      : view.setUint32(position, value),
  };
}

/** Correct the presentation window of the one AAC track in a muxer's tail moov. */
export function editAacMoov(original: Uint8Array, sampleRate: number, frames: number): Uint8Array<ArrayBuffer> | undefined {
  if (!Number.isSafeInteger(frames) || frames <= 0 || ![32000, 44100, 48000].includes(sampleRate)) return;
  const bytes = new Uint8Array(original);
  const view = new DataView(bytes.buffer);
  const [moov] = boxes(view, 0, bytes.length);
  if (moov?.type !== "moov" || moov.end !== bytes.length) return;
  const children = (box: Box) => boxes(view, box.start + BOX_HEADER, box.end);
  const movie = children(moov);
  const header = movie.find(box => box.type === "mvhd");
  if (!header) return;
  const movieDuration = durationField(view, header);
  const movieScale = view.getUint32(movieDuration.position - 4);
  if (!movieScale) return;

  let audio: { track: Box; media: Box; duration: ReturnType<typeof durationField> } | undefined;
  let videoDuration = 0;
  for (const track of movie.filter(box => box.type === "trak")) {
    const parts = children(track);
    const header = parts.find(box => box.type === "tkhd");
    const media = parts.find(box => box.type === "mdia");
    if (!header || !media) return;
    const duration = durationField(view, header, true);
    const mediaParts = children(media);
    const handler = mediaParts.find(box => box.type === "hdlr");
    const mediaHeader = mediaParts.find(box => box.type === "mdhd");
    if (!handler || !mediaHeader || handler.end - handler.start < 20) return;
    const type = view.getUint32(handler.start + 16);
    if (type !== 0x736f756e) { // soun
      videoDuration = Math.max(videoDuration, duration.get());
      continue;
    }

    const raw = durationField(view, mediaHeader);
    const padded = Math.ceil((frames + MEDIA_START) / AAC_BLOCK_FRAMES) * AAC_BLOCK_FRAMES;
    if (audio || parts.some(box => box.type === "edts") || view.getUint32(raw.position - 4) !== sampleRate || raw.get() !== padded) return;
    audio = { track, media, duration };
  }
  if (!audio) return;

  const duration = Math.round(frames * movieScale / sampleRate);
  if (duration <= 0 || duration > audio.duration.get()) return;
  const box = new Uint8Array(44);
  const entry = new DataView(box.buffer);
  entry.setUint32(0, box.length);
  entry.setUint32(4, 0x65647473); // edts
  entry.setUint32(8, box.length - BOX_HEADER);
  entry.setUint32(12, 0x656c7374); // elst
  entry.setUint32(16, 1 << 24); // version 1
  entry.setUint32(20, 1);
  entry.setBigUint64(24, BigInt(duration));
  entry.setBigInt64(32, BigInt(MEDIA_START));
  entry.setUint32(40, 1 << 16); // normal playback rate
  audio.duration.set(duration);
  movieDuration.set(Math.max(videoDuration, duration));
  view.setUint32(0, bytes.length + box.length);
  view.setUint32(audio.track.start, audio.track.end - audio.track.start + box.length);
  const output = new Uint8Array(bytes.length + box.length);
  output.set(bytes.subarray(0, audio.media.start));
  output.set(box, audio.media.start);
  output.set(bytes.subarray(audio.media.start), audio.media.start + box.length);
  return output;
}

export function tauriAacMp4(
  format: "mp4" | "mov",
  file: WritableFileTarget | undefined,
  sampleRate: number,
  frames: number,
) {
  let replacement: { position: number; end: number; data: Uint8Array<ArrayBuffer> } | undefined;
  const options = {
    fastStart: false as const, // Expanding the last box cannot move media chunks.
    onMoov(bytes: Uint8Array, position: number) {
      const data = editAacMoov(bytes, sampleRate, frames);
      if (data) replacement = { position, end: position + bytes.length, data };
    },
  };
  const target: WritableFileTarget | undefined = file && {
    async createWritable() {
      const writer = (await file.createWritable()).getWriter();
      let end = 0;
      return new WritableStream({
        async write(chunk) {
          await writer.write(chunk);
          end = Math.max(end, chunk.position + chunk.data.byteLength);
        },
        async close() {
          if (replacement?.end === end) {
            await writer.write({ type: "write", position: replacement.position, data: replacement.data });
          }
          await writer.close();
        },
        abort: reason => writer.abort(reason),
      });
    },
  };
  return {
    format: format === "mov" ? new MovOutputFormat(options) : new Mp4OutputFormat(options),
    target,
    finish(blob: Blob | undefined) {
      return blob && replacement?.end === blob.size
        ? new Blob([blob.slice(0, replacement.position), replacement.data], { type: blob.type })
        : blob;
    },
  };
}
