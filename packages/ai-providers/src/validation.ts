/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ProviderError } from "./errors.js";
import type { ProviderId } from "./catalog.js";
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
    !Object.hasOwn(input, "prompt") ||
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
