/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { MANIFEST_VERSION, toRecord } from '@orbital/assets';

import type { Entity, World } from 'koota';

import {
  Composition,
  Computed,
  Fonts,
  FrameRate,
  Library,
  Name,
  Project,
  Size,
  Source,
  Workarea,
} from '../traits';
import {
  COMPOSITION_CONTRACT_VERSION,
  assertCompositionDefinition,
  validateCompositionDefinition,
  type AssetManifest,
  type CompositionDefinition,
  type CompositionValidationResult,
  type FontRequirement,
} from './composition';

export type ExtractCompositionOverrides<TProps = unknown> = Partial<
  Omit<CompositionDefinition<TProps>, 'version'>
>;

/** Validates `composition`, binds it to `world`, and syncs `FrameRate`. */
export function applyCompositionToWorld<TProps = unknown>(
  world: World,
  composition: CompositionDefinition<TProps>,
): CompositionDefinition<TProps> {
  const valid = assertCompositionDefinition<TProps>(composition);
  world.set(Composition, valid);
  world.set(FrameRate, { value: valid.fps });
  return valid;
}

/** Derives a `CompositionDefinition` v1 from `world` and `scene` and validates it. */
export function extractCompositionDefinition<TProps = unknown>(
  world: World,
  scene: Entity,
  overrides?: ExtractCompositionOverrides<TProps>,
): CompositionValidationResult<TProps> {
  const sid = scene.id();
  const computed = scene.get(Computed);
  const size = scene.get(Size);
  const workarea = scene.get(Workarea);

  const id =
    overrides?.id ??
    (scene.get(Source)?.value ||
      scene.get(Name)?.value ||
      world.get(Project)?.id ||
      `scene-${sid}`);

  const width = overrides?.width ?? Math.round(computed?.width || size?.width || 0);
  const height = overrides?.height ?? Math.round(computed?.height || size?.height || 0);
  const fps = overrides?.fps ?? world.get(FrameRate)?.value ?? 30;

  const sceneDuration = computed?.duration || computed?.end || 0;
  const workareaDuration = workarea
    ? Math.max(0, (workarea.end || sceneDuration) - workarea.start)
    : sceneDuration;
  const durationInFrames =
    overrides?.durationInFrames ?? Math.round(workareaDuration || sceneDuration);

  const library = world.get(Library);
  const assets: AssetManifest =
    overrides?.assets ??
    (library
      ? {
          version: MANIFEST_VERSION,
          folders: [...library.folders()],
          assets: library.assets().map(toRecord),
        }
      : { version: MANIFEST_VERSION, folders: [], assets: [] });

  const fontList = world.get(Fonts)?.list ?? [];
  const fonts: FontRequirement[] | undefined =
    overrides?.fonts ??
    (fontList.length > 0 ? fontList.map((f) => ({ family: f.family })) : undefined);

  const candidate = {
    version: COMPOSITION_CONTRACT_VERSION,
    id,
    width,
    height,
    fps,
    durationInFrames,
    inputProps: (overrides && 'inputProps' in overrides ? overrides.inputProps : {}) as TProps,
    assets,
    ...(fonts ? { fonts } : {}),
    ...(overrides?.metadata !== undefined ? { metadata: overrides.metadata } : {}),
    ...(overrides?.error !== undefined ? { error: overrides.error } : {}),
  };

  return validateCompositionDefinition<TProps>(candidate);
}

/**
 * Resolves the active `CompositionDefinition` v1 for `(world, scene)`:
 * explicit overrides take precedence, then bound world `Composition`, then
 * extraction from world/scene state. Throws if invalid.
 */
export function resolveWorldComposition<TProps = unknown>(
  world: World,
  scene: Entity,
  explicit?: CompositionDefinition<TProps>,
): CompositionDefinition<TProps> {
  if (explicit !== undefined) {
    return applyCompositionToWorld(world, explicit);
  }

  const bound = world.get(Composition);
  if (bound != null) {
    const valid = assertCompositionDefinition<TProps>(bound);
    world.set(FrameRate, { value: valid.fps });
    return valid;
  }

  const extracted = extractCompositionDefinition<TProps>(world, scene);
  if (!extracted.ok) {
    const formatted = extracted.errors
      .map((issue) => `${issue.path || '<root>'} [${issue.code}]: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid composition definition: ${formatted}`);
  }

  return extracted.value;
}
