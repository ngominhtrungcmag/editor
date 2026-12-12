/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ProviderError } from "./errors.js";
import type { InputImage, ProviderId } from "./catalog.js";
import type { ProviderRequestOptions } from "./types.js";

export function object(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return;
  const prototype = Object.getPrototypeOf(value);
  if (prototype === Object.prototype || prototype === null) return value as Record<string, unknown>;
}

export function generationInput(raw: unknown, model: string, fields: object): Record<string, unknown> {
  const input = object(raw);
  if (
    !input ||
    !Object.hasOwn(input, "model") ||
    input.model !== model ||
    // A model with a prompt field requires it; an image-only model (upscale) has none.
    (Object.hasOwn(fields, "prompt") && !Object.hasOwn(input, "prompt")) ||
    Reflect.ownKeys(input).some(
      (field) => typeof field !== "string" || (field !== "model" && !Object.hasOwn(fields, field)),
    )
  ) {
    throw new ProviderError("invalid-input");
  }
  return input;
}

export function boundedText(value: unknown, maxLength: number): string {
  if (typeof value !== "string" || value.length > maxLength || !value.trim())
    throw new ProviderError("invalid-input");
  return value;
}

/** A finite number within the model's documented range; undefined stays undefined. */
export function ranged(value: unknown, field: { min: number; max: number }): number | undefined {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isFinite(value) || value < field.min || value > field.max)
    throw new ProviderError("invalid-input");
  return value;
}

export function flag(value: unknown): boolean {
  if (value !== undefined && typeof value !== "boolean") throw new ProviderError("invalid-input");
  return value === true;
}

const startsWith = (bytes: Uint8Array, head: number[]) => head.every((byte, index) => bytes[index] === byte);

/** The type the bytes really are (by signature); undefined for anything that is not PNG, JPEG or WebP. */
export function sniffImage(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && bytes.length > 12 && startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50]))
    return "image/webp";
}

/**
 * The request's input images: a count within the model's range, each of an
 * allowed type whose bytes match what is claimed, within the per-image and
 * total byte caps. Checked before any request is made.
 */
export function inputImages(
  value: unknown,
  spec: { min: number; max: number; maxBytes: number; maxTotalBytes: number; mediaTypes: readonly string[] },
): InputImage[] {
  if (!Array.isArray(value) || value.length < spec.min || value.length > spec.max) throw new ProviderError("invalid-input");
  let total = 0;
  return value.map((entry) => {
    const image = object(entry);
    const bytes = image?.bytes;
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > spec.maxBytes)
      throw new ProviderError("invalid-input");
    total += bytes.byteLength;
    const type = sniffImage(bytes);
    if (total > spec.maxTotalBytes || !type || type !== image?.mediaType || !spec.mediaTypes.includes(type))
      throw new ProviderError("invalid-input");
    return { mediaType: type, bytes: bytes as Uint8Array<ArrayBuffer> };
  });
}

export function option<T extends string>(value: unknown, field: { values: readonly T[]; default: T }): T {
  if (value === undefined) return field.default;
  const match = field.values.find((choice) => choice === value);
  if (match === undefined) throw new ProviderError("invalid-input");
  return match;
}

export function providerKey(provider: ProviderId, options: ProviderRequestOptions): string {
  const credential = options.credential;
  if (
    credential?.provider !== provider ||
    typeof credential.key !== "string" ||
    !credential.key ||
    credential.key.length > 512 ||
    /[^!-~]/.test(credential.key)
  ) {
    throw new ProviderError("missing-credential");
  }
  return credential.key;
}
