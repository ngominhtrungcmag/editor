/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { World } from 'koota';

import type { FrameClockSample } from '../clock';
import {
  assertCompositionDefinition,
  validateCompositionDefinition,
  type CompositionDefinition,
} from '../contract';
import {
  collectWorldReadinessDiagnostics,
  type WorldReadinessDiagnostics,
} from '../readiness';
import { Fonts, Library } from '../traits';
import type { CompositionPlayer } from './composition-player';

export type ThumbnailResult<T> = {
  compositionId: string;
  frameIndex: number;
  timeSeconds: number;
  width: number;
  height: number;
  fps: number;
  data: T;
};

/** Renders a single thumbnail frame through `CompositionPlayer` and the composition contract. */
export async function renderCompositionThumbnail<T>(
  player: CompositionPlayer,
  options: {
    frameIndex: number;
    renderFrame: (sample: FrameClockSample, composition: CompositionDefinition) => Promise<T> | T;
  },
): Promise<ThumbnailResult<T>> {
  const composition = assertCompositionDefinition(player.getState().composition);
  const sample = player.seek(options.frameIndex);
  const data = await options.renderFrame(sample, composition);

  return {
    compositionId: composition.id,
    frameIndex: sample.frameIndex,
    timeSeconds: sample.compositionTimeSeconds,
    width: composition.width,
    height: composition.height,
    fps: composition.fps,
    data,
  };
}

export type FilmstripResult<T> = {
  compositionId: string;
  width: number;
  height: number;
  fps: number;
  frames: ThumbnailResult<T>[];
};

/**
 * Renders a filmstrip by delegating every frame to `renderCompositionThumbnail`
 * in ascending deduplicated order and returning results in the requested order.
 */
export async function renderCompositionFilmstrip<T>(
  player: CompositionPlayer,
  options: {
    frames: number[];
    renderFrame: (sample: FrameClockSample, composition: CompositionDefinition) => Promise<T> | T;
  },
): Promise<FilmstripResult<T>> {
  const composition = assertCompositionDefinition(player.getState().composition);
  const order = [...new Set(options.frames)].sort((a, b) => a - b);
  const rendered = new Map<number, ThumbnailResult<T>>();

  for (const frameIndex of order) {
    const thumb = await renderCompositionThumbnail(player, {
      frameIndex,
      renderFrame: options.renderFrame,
    });
    rendered.set(frameIndex, thumb);
  }

  return {
    compositionId: composition.id,
    width: composition.width,
    height: composition.height,
    fps: composition.fps,
    frames: options.frames.map((frameIndex) => rendered.get(frameIndex)!),
  };
}

export type PreflightIssueCode =
  | 'INVALID_COMPOSITION'
  | 'FONT_UNAVAILABLE'
  | 'ASSET_UNAVAILABLE'
  | 'BARRIER_PENDING'
  | 'BARRIER_FAILED';

export type PreflightIssue = {
  code: PreflightIssueCode;
  severity: 'error' | 'warning';
  message: string;
  remediation: string;
  asset?: string;
  font?: string;
  barrier?: string;
};

export type PreflightReport = {
  ok: boolean;
  readyToExport: boolean;
  compositionId: string | null;
  issues: PreflightIssue[];
  diagnostics: WorldReadinessDiagnostics;
};

/** Checks composition validity, readiness barriers, required fonts, and assets before export. */
export function runCompositionPreflight(
  player: CompositionPlayer,
  world: World,
): PreflightReport {
  player.refreshReadiness();
  const diagnostics = collectWorldReadinessDiagnostics(world);
  const state = player.getState();
  const validation = validateCompositionDefinition(state.composition);
  const issues: PreflightIssue[] = [];

  if (!validation.ok) {
    for (const err of validation.errors) {
      issues.push({
        code: 'INVALID_COMPOSITION',
        severity: 'error',
        message: `${err.path || '<root>'} [${err.code}]: ${err.message}`,
        remediation: 'Provide a valid CompositionDefinition v1 before exporting.',
      });
    }
  }

  const reportedAssets = new Set<string>();
  for (const item of diagnostics.items) {
    if (item.asset) reportedAssets.add(item.asset);

    if (item.status === 'pending') {
      issues.push({
        code: 'BARRIER_PENDING',
        severity: 'warning',
        message: item.message,
        remediation: item.remediation,
        ...(item.barrier ? { barrier: item.barrier } : {}),
        ...(item.asset ? { asset: item.asset } : {}),
      });
    } else if (item.status === 'failed' && item.barrier) {
      issues.push({
        code: 'BARRIER_FAILED',
        severity: 'error',
        message: item.message,
        remediation: item.remediation,
        barrier: item.barrier,
      });
    } else if (item.status === 'failed' || item.status === 'missing') {
      issues.push({
        code: 'ASSET_UNAVAILABLE',
        severity: 'error',
        message: item.message,
        remediation: item.remediation,
        ...(item.asset ? { asset: item.asset } : {}),
      });
    }
  }

  if (validation.ok) {
    const comp = validation.value;
    const registeredFamilies = new Set(
      (world.get(Fonts)?.list ?? []).map((f) => f.family.trim().toLowerCase()),
    );

    for (const font of comp.fonts ?? []) {
      if (font.required === false) continue;
      const normalized = font.family.trim().toLowerCase();
      if (!registeredFamilies.has(normalized)) {
        issues.push({
          code: 'FONT_UNAVAILABLE',
          severity: 'error',
          font: font.family,
          message: `Required font "${font.family}" is not registered in the world`,
          remediation: 'Ensure the required font family is installed or registered in the project before rendering.',
        });
      }
    }

    const library = world.get(Library);
    if (library) {
      for (const asset of comp.assets.assets) {
        if (!library.get(asset.id) && !reportedAssets.has(asset.id)) {
          issues.push({
            code: 'ASSET_UNAVAILABLE',
            severity: 'error',
            asset: asset.path || asset.id,
            message: `Composition asset "${asset.path || asset.id}" (${asset.id}) is missing from the project library`,
            remediation: 'Verify the asset exists in assets.yml and on disk, or re-import the media file.',
          });
        }
      }
    }
  }

  const hasError = issues.some((issue) => issue.severity === 'error');
  const hasPending = issues.some((issue) => issue.code === 'BARRIER_PENDING');

  return {
    ok: !hasError,
    readyToExport: !hasError && !hasPending,
    compositionId: validation.ok ? validation.value.id : null,
    issues,
    diagnostics,
  };
}
