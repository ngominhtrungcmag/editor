/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ProviderError } from "./errors.js";
import type { GeneratedMedia } from "./types.js";

const text = new TextDecoder();
const label = (bytes: Uint8Array, offset: number) => text.decode(bytes.subarray(offset, offset + 4));
export const MAX_MEDIA_BYTES = 24 * 1024 * 1024;

export function wavOutput(encoded: unknown): GeneratedMedia {
  if (typeof encoded !== "string" || !encoded || encoded.length % 4 !== 0)
    throw new ProviderError("invalid-response");
  if (encoded.length > Math.ceil(MAX_MEDIA_BYTES / 3) * 4) throw new ProviderError("response-too-large");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new ProviderError("invalid-response");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.byteLength > MAX_MEDIA_BYTES) throw new ProviderError("response-too-large");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.byteLength < 46 ||
    label(bytes, 0) !== "RIFF" ||
    label(bytes, 8) !== "WAVE" ||
    view.getUint32(4, true) + 8 !== bytes.byteLength
  ) {
    throw new ProviderError("invalid-response");
  }
  let pcm = false;
  let data = false;
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const tag = label(bytes, offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > bytes.byteLength) throw new ProviderError("invalid-response");
    if (tag === "fmt ") {
      if (
        pcm ||
        size < 16 ||
        view.getUint16(start, true) !== 1 ||
        view.getUint16(start + 2, true) !== 1 ||
        view.getUint32(start + 4, true) !== 24_000 ||
        view.getUint32(start + 8, true) !== 48_000 ||
        view.getUint16(start + 12, true) !== 2 ||
        view.getUint16(start + 14, true) !== 16
      )
        throw new ProviderError("invalid-response");
      pcm = true;
    } else if (tag === "data") {
      if (!pcm || data || !size || size % 2) throw new ProviderError("invalid-response");
      data = true;
    }
  }
  if (!data || offset !== bytes.byteLength) throw new ProviderError("invalid-response");
  return { mediaType: "audio/wav", bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
}

// Raw MP3 bytes: an ID3 tag or an MPEG audio frame sync up front.
export function mp3Output(bytes: Uint8Array<ArrayBuffer>): GeneratedMedia {
  if (bytes.byteLength > MAX_MEDIA_BYTES) throw new ProviderError("response-too-large");
  const id3 = bytes.byteLength >= 3 && label(bytes, 0).startsWith("ID3");
  const sync = bytes.byteLength >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0;
  if (!id3 && !sync) throw new ProviderError("invalid-response");
  return { mediaType: "audio/mpeg", bytes };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function imageOutput(bytes: Uint8Array<ArrayBuffer>, format: "jpeg" | "png" | "webp"): GeneratedMedia {
  const length = bytes.byteLength;
  const view = new DataView(bytes.buffer, bytes.byteOffset, length);
  let valid: boolean;
  switch (format) {
    case "png":
      valid =
        length >= 57 &&
        PNG_SIGNATURE.every((byte, index) => bytes[index] === byte) &&
        view.getUint32(8) === 13 &&
        label(bytes, 12) === "IHDR" &&
        view.getUint32(16) > 0 &&
        view.getUint32(20) > 0 &&
        view.getUint32(length - 12) === 0 &&
        label(bytes, length - 8) === "IEND";
      break;
    case "jpeg":
      valid =
        length > 10 &&
        bytes[0] === 0xff &&
        bytes[1] === 0xd8 &&
        bytes[2] === 0xff &&
        bytes[length - 2] === 0xff &&
        bytes[length - 1] === 0xd9;
      break;
    case "webp":
      valid =
        length > 20 &&
        label(bytes, 0) === "RIFF" &&
        view.getUint32(4, true) + 8 === length &&
        label(bytes, 8) === "WEBP" &&
        ["VP8 ", "VP8L", "VP8X"].includes(label(bytes, 12));
      break;
  }
  if (!valid) throw new ProviderError("invalid-response");
  return { mediaType: `image/${format}`, bytes };
}

export function mp4Output(bytes: Uint8Array<ArrayBuffer>): GeneratedMedia {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 16 || view.getUint32(0) < 16 || view.getUint32(0) > bytes.length || view.getUint32(4) !== 0x66747970)
    throw new ProviderError("invalid-response");
  return { bytes, mediaType: "video/mp4" as const };
}
