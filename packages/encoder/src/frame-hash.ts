/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/** Standard FIPS 180-4 SHA-256 returning a 64-character lowercase hex digest. */
export function sha256Hex(bytes: Uint8Array): string {
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLength / 0x100000000);
  const lowBits = bitLength >>> 0;
  view.setUint32(paddedLength - 8, highBits, false);
  view.setUint32(paddedLength - 4, lowBits, false);

  const hash = new Uint32Array(SHA256_INIT);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = hash[0]!;
    let b = hash[1]!;
    let c = hash[2]!;
    let d = hash[3]!;
    let e = hash[4]!;
    let f = hash[5]!;
    let g = hash[6]!;
    let h = hash[7]!;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0]! + a) >>> 0;
    hash[1] = (hash[1]! + b) >>> 0;
    hash[2] = (hash[2]! + c) >>> 0;
    hash[3] = (hash[3]! + d) >>> 0;
    hash[4] = (hash[4]! + e) >>> 0;
    hash[5] = (hash[5]! + f) >>> 0;
    hash[6] = (hash[6]! + g) >>> 0;
    hash[7] = (hash[7]! + h) >>> 0;
  }

  let hex = '';
  for (let i = 0; i < hash.length; i++) {
    hex += hash[i]!.toString(16).padStart(8, '0');
  }
  return hex;
}

/** Deterministic JSON serialization with object keys sorted lexicographically. */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }

  if (Array.isArray(value)) {
    const items = value.map((item) => (item === undefined ? 'null' : canonicalizeJson(item)));
    return `[${items.join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const entry = record[key];
    if (entry === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalizeJson(entry)}`);
  }
  return `{${parts.join(',')}}`;
}

/** Computes a SHA-256 digest of encoded PNG bytes. */
export function hashPngBytes(png: Uint8Array): string {
  return sha256Hex(png);
}

export type FrameHashMeta = {
  frameIndex: number;
  width: number;
  height: number;
  compositionId?: string;
  inputProps?: unknown;
};

export type FrameHashRecord = {
  frameIndex: number;
  width: number;
  height: number;
  pixelHash: string;
  inputHash: string;
  frameHash: string;
};

/** Computes deterministic pixel, input, and combined frame hashes for an RGBA buffer. */
export function hashFrameBuffer(
  pixels: Uint8Array | Uint8ClampedArray,
  meta: FrameHashMeta,
): FrameHashRecord {
  if (!Number.isInteger(meta.width) || meta.width <= 0 || !Number.isInteger(meta.height) || meta.height <= 0) {
    throw new RangeError(`Invalid frame dimensions: ${meta.width}x${meta.height}`);
  }
  const expectedBytes = meta.width * meta.height * 4;
  if (pixels.byteLength !== expectedBytes) {
    throw new RangeError(
      `Expected ${expectedBytes} RGBA bytes for ${meta.width}x${meta.height}, got ${pixels.byteLength}`,
    );
  }

  const rawBytes = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  const pixelHash = sha256Hex(rawBytes);
  const encoder = new TextEncoder();
  const inputPayload = canonicalizeJson({
    compositionId: meta.compositionId ?? '',
    frameIndex: meta.frameIndex,
    width: meta.width,
    height: meta.height,
    inputProps: meta.inputProps ?? null,
  });
  const inputHash = sha256Hex(encoder.encode(inputPayload));
  const frameHash = sha256Hex(encoder.encode(`${pixelHash}:${inputHash}`));

  return {
    frameIndex: meta.frameIndex,
    width: meta.width,
    height: meta.height,
    pixelHash,
    inputHash,
    frameHash,
  };
}

export type GoldenCaptureFixture = {
  version: 1;
  compositionId: string;
  fps: number;
  inputProps: unknown;
  frames: FrameHashRecord[];
};

export type GoldenMismatchReason =
  | 'missing_expected'
  | 'missing_actual'
  | 'dimensions_mismatch'
  | 'hash_mismatch';

export type GoldenMismatch = {
  frameIndex: number;
  reason: GoldenMismatchReason;
  expected: FrameHashRecord | null;
  actual: FrameHashRecord | null;
  message: string;
};

export type GoldenComparisonResult = {
  ok: boolean;
  checkedFrames: number;
  mismatches: GoldenMismatch[];
};

/** Compares actual frame hash records against a versioned golden capture fixture. */
export function compareGoldenCapture(
  expected: GoldenCaptureFixture,
  actualFrames: FrameHashRecord[],
): GoldenComparisonResult {
  const expectedMap = new Map<number, FrameHashRecord>();
  for (const frame of expected.frames) expectedMap.set(frame.frameIndex, frame);

  const actualMap = new Map<number, FrameHashRecord>();
  for (const frame of actualFrames) actualMap.set(frame.frameIndex, frame);

  const allFrames = Array.from(new Set([...expectedMap.keys(), ...actualMap.keys()])).sort((a, b) => a - b);
  const mismatches: GoldenMismatch[] = [];

  for (const frameIndex of allFrames) {
    const exp = expectedMap.get(frameIndex) ?? null;
    const act = actualMap.get(frameIndex) ?? null;

    if (!act) {
      mismatches.push({
        frameIndex,
        reason: 'missing_actual',
        expected: exp,
        actual: null,
        message: `Frame ${frameIndex}: missing actual frame (expected ${exp!.frameHash})`,
      });
      continue;
    }

    if (!exp) {
      mismatches.push({
        frameIndex,
        reason: 'missing_expected',
        expected: null,
        actual: act,
        message: `Frame ${frameIndex}: unexpected frame (actual ${act.frameHash})`,
      });
      continue;
    }

    if (exp.width !== act.width || exp.height !== act.height) {
      mismatches.push({
        frameIndex,
        reason: 'dimensions_mismatch',
        expected: exp,
        actual: act,
        message: `Frame ${frameIndex}: dimensions mismatch (expected ${exp.width}x${exp.height}, actual ${act.width}x${act.height})`,
      });
      continue;
    }

    if (
      exp.frameHash !== act.frameHash
      || exp.pixelHash !== act.pixelHash
      || exp.inputHash !== act.inputHash
    ) {
      mismatches.push({
        frameIndex,
        reason: 'hash_mismatch',
        expected: exp,
        actual: act,
        message: `Frame ${frameIndex}: hash mismatch (expected ${exp.frameHash}, actual ${act.frameHash})`,
      });
    }
  }

  return {
    ok: mismatches.length === 0,
    checkedFrames: allFrames.length,
    mismatches,
  };
}

/** Asserts that `actualFrames` match `expected`, throwing a detailed error on mismatch. */
export function assertGoldenCapture(
  expected: GoldenCaptureFixture,
  actualFrames: FrameHashRecord[],
): void {
  const result = compareGoldenCapture(expected, actualFrames);
  if (result.ok) return;

  const details = result.mismatches.map((m) => m.message).join('; ');
  throw new Error(`Golden capture mismatch: ${details}`);
}
