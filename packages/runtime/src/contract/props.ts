/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  applyCompositionMetadata,
  assertCompositionDefinition,
  type CompositionDefinition,
  type CompositionMetadataResolver,
} from './composition';

/** Parses a JSON string into untyped input props, returning a structured error on invalid JSON. */
export function parseInputPropsJson(
  raw: string,
): { ok: true; value: unknown } | { ok: false; error: Error } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (err) {
    return {
      ok: false,
      error: new Error(
        `Invalid input props JSON: ${err instanceof Error ? err.message : String(err)}`,
      ),
    };
  }
}

/** Serializes input props to JSON, throwing a descriptive error if unserializable or undefined. */
export function serializeInputProps(props: unknown): string {
  if (props === undefined) {
    throw new Error('Cannot serialize undefined input props to JSON.');
  }

  try {
    const serialized = JSON.stringify(props);
    if (serialized === undefined) {
      throw new Error('JSON.stringify returned undefined.');
    }
    return serialized;
  } catch (err) {
    throw new Error(
      `Failed to serialize input props: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * Applies `inputProps` overrides and optional `resolveMetadata(effectiveProps)`
 * onto a copy of `base`, returning a validated `CompositionDefinition`.
 */
export async function resolveDynamicMetadata<TProps = unknown>(
  base: CompositionDefinition<TProps>,
  options?: {
    inputProps?: unknown;
    resolveMetadata?: CompositionMetadataResolver;
  },
): Promise<CompositionDefinition<TProps>> {
  const validBase = assertCompositionDefinition<TProps>(base);
  const effectiveProps =
    options !== undefined && 'inputProps' in options && options.inputProps !== undefined
      ? options.inputProps
      : validBase.inputProps;

  const baseWithProps: CompositionDefinition<TProps> = {
    ...validBase,
    inputProps: effectiveProps as TProps,
  };

  if (!options?.resolveMetadata) {
    return assertCompositionDefinition<TProps>(baseWithProps);
  }

  let resolved: Awaited<ReturnType<CompositionMetadataResolver>>;
  try {
    resolved = await options.resolveMetadata(effectiveProps);
  } catch (err) {
    throw new Error(
      `Failed to resolve dynamic composition metadata: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const merged = applyCompositionMetadata<TProps>(baseWithProps, resolved);
  if (!merged.ok) {
    const formatted = merged.errors
      .map((issue) => `${issue.path || '<root>'} [${issue.code}]: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid dynamic composition metadata: ${formatted}`);
  }

  return merged.value;
}
