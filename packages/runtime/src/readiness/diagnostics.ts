/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { World } from 'koota';

import { AssetId, FramePromises, Library, Readiness, Source, SourceError } from '../traits';
import type { ReadinessCategory, ReadinessEntry } from './barrier';

export type ReadinessState = 'ready' | 'buffering' | 'error';

export type AssetDiagnosticStatus = 'pending' | 'failed' | 'missing' | 'ready';

export type AssetDiagnosticItem = {
  asset?: string;
  barrier?: string;
  category: ReadinessCategory;
  status: AssetDiagnosticStatus;
  message: string;
  remediation: string;
  node?: string;
};

export type WorldReadinessDiagnostics = {
  state: ReadinessState;
  isBuffering: boolean;
  hasErrors: boolean;
  pendingBarriers: ReadinessEntry[];
  failedBarriers: ReadinessEntry[];
  items: AssetDiagnosticItem[];
};

function remediationFor(category: ReadinessCategory, status: AssetDiagnosticStatus): string {
  switch (category) {
    case 'font':
      return 'Ensure the required font family is installed or registered in the project before rendering.';
    case 'media':
      if (status === 'missing') {
        return 'Verify the asset exists in assets.yml and on disk, or re-import the media file.';
      }
      if (status === 'failed') {
        return 'Check the media file format/path and retry loading or transcoding the asset.';
      }
      return 'Wait for media decoding to finish before sampling frames.';
    case 'async-data':
      return 'Verify async data source availability and retry once data resolves.';
    case 'surface':
      return 'Wait for the render surface/WebGPU context to initialize or reload the renderer.';
    default:
      return 'Wait for pending readiness barriers to settle or resolve the underlying error.';
  }
}

/** Returns true when `world` has pending readiness barriers or pending frame promises. */
export function isWorldBuffering(world: World): boolean {
  if (world.get(Readiness)?.hasPending()) return true;
  return world.get(FramePromises)?.list?.some((promise) => promise !== null) ?? false;
}

/** Collects structured buffering, barrier, and asset diagnostics from `world`. */
export function collectWorldReadinessDiagnostics(world: World): WorldReadinessDiagnostics {
  const barrier = world.get(Readiness);
  const pendingBarriers = barrier?.getPending() ?? [];
  const failedBarriers = barrier?.getFailures() ?? [];
  const items: AssetDiagnosticItem[] = [];

  for (const entry of pendingBarriers) {
    items.push({
      barrier: entry.label,
      category: entry.category,
      status: 'pending',
      message: `Waiting for readiness barrier "${entry.label}" (${entry.category})`,
      remediation: remediationFor(entry.category, 'pending'),
    });
  }

  for (const entry of failedBarriers) {
    items.push({
      barrier: entry.label,
      category: entry.category,
      status: 'failed',
      message: entry.error?.message ?? `Readiness barrier "${entry.label}" (${entry.category}) failed`,
      remediation: remediationFor(entry.category, 'failed'),
    });
  }

  const pendingPromisesCount =
    world.get(FramePromises)?.list?.filter((promise) => promise !== null).length ?? 0;
  if (pendingPromisesCount > 0) {
    items.push({
      barrier: 'frame-promises',
      category: 'media',
      status: 'pending',
      message: `Waiting for ${pendingPromisesCount} pending frame promise${pendingPromisesCount === 1 ? '' : 's'}`,
      remediation: remediationFor('media', 'pending'),
    });
  }

  for (const entity of world.query(SourceError)) {
    const failure = entity.get(SourceError);
    if (!failure) continue;
    const asset = entity.get(AssetId)?.value || undefined;
    const node = entity.get(Source)?.value || undefined;
    items.push({
      ...(asset ? { asset } : {}),
      ...(node ? { node } : {}),
      category: 'media',
      status: 'failed',
      message: `Source failed to load: ${failure.value}`,
      remediation: remediationFor('media', 'failed'),
    });
  }

  const library = world.get(Library);
  if (library) {
    for (const entity of world.query(AssetId)) {
      const assetId = entity.get(AssetId)?.value;
      if (!assetId || library.get(assetId)) continue;
      const node = entity.get(Source)?.value || undefined;
      items.push({
        asset: assetId,
        ...(node ? { node } : {}),
        category: 'media',
        status: 'missing',
        message: `Asset "${assetId}" is missing from the project library`,
        remediation: remediationFor('media', 'missing'),
      });
    }
  }

  const isBuffering = pendingBarriers.length > 0 || pendingPromisesCount > 0;
  const hasErrors =
    failedBarriers.length > 0 ||
    items.some((item) => item.status === 'failed' || item.status === 'missing');
  const state: ReadinessState = hasErrors ? 'error' : isBuffering ? 'buffering' : 'ready';

  return {
    state,
    isBuffering,
    hasErrors,
    pendingBarriers,
    failedBarriers,
    items,
  };
}
