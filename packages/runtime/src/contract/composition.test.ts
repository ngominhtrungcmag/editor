/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import {
  COMPOSITION_CONTRACT_VERSION,
  applyCompositionMetadata,
  assertCompositionDefinition,
  createCompositionDefinition,
  validateCompositionDefinition,
  type AssetManifest,
  type CompositionDefinition,
} from './composition';

function makeValidAssets(): AssetManifest {
  return {
    version: 1,
    folders: ['b-roll'],
    assets: [
      {
        id: 'asset-1',
        path: 'b-roll/clip.mp4',
        source: 'assets/clip.mp4',
        type: 'VIDEO',
        mimeType: 'video/mp4',
        width: 1920,
        height: 1080,
        duration: 5,
        frameRate: 30,
        createdAt: '2026-12-20T00:00:00.000Z',
        bitRate: 5_000_000,
      },
    ],
  };
}

function makeMinimalComposition(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    version: COMPOSITION_CONTRACT_VERSION,
    id: 'main-scene',
    width: 1920,
    height: 1080,
    fps: 30,
    durationInFrames: 450,
    inputProps: { title: 'Orbital Studio' },
    assets: { version: 1, folders: [], assets: [] },
    ...overrides,
  };
}

describe('composition contract v1', () => {
  describe('validateCompositionDefinition', () => {
    it('accepts a minimal valid composition', () => {
      const input = makeMinimalComposition();
      const result = validateCompositionDefinition(input);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.version).toBe(1);
        expect(result.value.id).toBe('main-scene');
      }
    });

    it('accepts a full valid composition with fonts, metadata, fractional fps, and error states', () => {
      const withNullError = makeMinimalComposition({
        fps: 29.97,
        inputProps: undefined,
        assets: makeValidAssets(),
        fonts: [
          { family: 'Inter', weight: 600, style: 'normal', required: true },
          { family: 'JetBrains Mono', weight: 'bold', style: 'italic', src: 'fonts/jb.woff2' },
        ],
        metadata: {
          width: 1080,
          height: 1920,
          fps: 60,
          durationInFrames: 900,
          inputProps: { aspectRatio: '9:16' },
          fonts: [{ family: 'Inter' }],
          assets: makeValidAssets(),
        },
        error: null,
      });

      expect(validateCompositionDefinition(withNullError).ok).toBe(true);

      const withErrorObject = makeMinimalComposition({
        error: {
          code: 'ASSET_UNAVAILABLE',
          message: 'Missing b-roll/clip.mp4',
          recoverable: true,
          field: 'assets.assets[0]',
          details: { assetId: 'asset-1' },
        },
      });
      expect(validateCompositionDefinition(withErrorObject).ok).toBe(true);
    });

    it('rejects non-object inputs', () => {
      for (const bad of [null, undefined, 'string', 42, []]) {
        const result = validateCompositionDefinition(bad);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.errors[0]?.code).toBe('INVALID_COMPOSITION');
        }
      }
    });

    it('rejects missing or wrong contract version', () => {
      for (const version of [undefined, 0, 2, '1']) {
        const result = validateCompositionDefinition(makeMinimalComposition({ version }));
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.errors.some((e) => e.path === 'version' && e.code === 'INVALID_CONTRACT_VERSION')).toBe(true);
        }
      }
    });

    it('rejects missing or empty id', () => {
      for (const id of [undefined, '', '   ', 123]) {
        const result = validateCompositionDefinition(makeMinimalComposition({ id }));
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.errors.some((e) => e.path === 'id' && e.code === 'INVALID_ID')).toBe(true);
        }
      }
    });

    it('rejects invalid dimensions, fps, and durationInFrames', () => {
      const badDims = validateCompositionDefinition(
        makeMinimalComposition({ width: 0, height: 1080.5 }),
      );
      expect(badDims.ok).toBe(false);
      if (!badDims.ok) {
        expect(badDims.errors.some((e) => e.path === 'width' && e.code === 'INVALID_DIMENSIONS')).toBe(true);
        expect(badDims.errors.some((e) => e.path === 'height' && e.code === 'INVALID_DIMENSIONS')).toBe(true);
      }

      for (const fps of [0, -30, Number.NaN, Number.POSITIVE_INFINITY, '30']) {
        const badFps = validateCompositionDefinition(makeMinimalComposition({ fps }));
        expect(badFps.ok).toBe(false);
        if (!badFps.ok) {
          expect(badFps.errors.some((e) => e.path === 'fps' && e.code === 'INVALID_FPS')).toBe(true);
        }
      }

      for (const durationInFrames of [0, -1, 12.5, Number.NaN]) {
        const badDuration = validateCompositionDefinition(
          makeMinimalComposition({ durationInFrames }),
        );
        expect(badDuration.ok).toBe(false);
        if (!badDuration.ok) {
          expect(badDuration.errors.some((e) => e.path === 'durationInFrames' && e.code === 'INVALID_DURATION')).toBe(true);
        }
      }
    });

    it('rejects missing inputProps key', () => {
      const input = makeMinimalComposition();
      delete input.inputProps;
      const result = validateCompositionDefinition(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.path === 'inputProps' && e.code === 'INVALID_INPUT_PROPS')).toBe(true);
      }
    });

    it('rejects invalid assets manifest and invalid asset records', () => {
      const badManifest = validateCompositionDefinition(
        makeMinimalComposition({
          assets: {
            version: 0,
            folders: [123],
            assets: [{ id: '', path: 'x', source: 'y', type: 'video', mimeType: 'video/mp4' }],
          },
        }),
      );
      expect(badManifest.ok).toBe(false);
      if (!badManifest.ok) {
        expect(badManifest.errors.some((e) => e.path === 'assets.version' && e.code === 'INVALID_ASSETS')).toBe(true);
        expect(badManifest.errors.some((e) => e.path === 'assets.folders' && e.code === 'INVALID_ASSETS')).toBe(true);
        expect(badManifest.errors.some((e) => e.path === 'assets.assets[0]' && e.code === 'INVALID_ASSETS')).toBe(true);
      }
    });

    it('rejects invalid font requirements', () => {
      const badFontsArray = validateCompositionDefinition(
        makeMinimalComposition({ fonts: 'Inter' }),
      );
      expect(badFontsArray.ok).toBe(false);
      if (!badFontsArray.ok) {
        expect(badFontsArray.errors[0]?.code).toBe('INVALID_FONTS');
      }

      const badFontFields = validateCompositionDefinition(
        makeMinimalComposition({
          fonts: [
            { family: '', weight: -100, style: 'condensed', src: '   ', required: 'yes' },
          ],
        }),
      );
      expect(badFontFields.ok).toBe(false);
      if (!badFontFields.ok) {
        expect(badFontFields.errors.map((e) => e.path)).toEqual([
          'fonts[0].family',
          'fonts[0].weight',
          'fonts[0].style',
          'fonts[0].src',
          'fonts[0].required',
        ]);
      }
    });

    it('rejects invalid metadata and invalid error state', () => {
      const badMetaType = validateCompositionDefinition(
        makeMinimalComposition({ metadata: 'invalid' }),
      );
      expect(badMetaType.ok).toBe(false);
      if (!badMetaType.ok) {
        expect(badMetaType.errors[0]?.code).toBe('INVALID_METADATA');
      }

      const badMetaAndError = validateCompositionDefinition(
        makeMinimalComposition({
          metadata: { width: -1, fps: 0, durationInFrames: 1.5 },
          error: { code: '', message: '', recoverable: 'true', field: '' },
        }),
      );
      expect(badMetaAndError.ok).toBe(false);
      if (!badMetaAndError.ok) {
        expect(badMetaAndError.errors.some((e) => e.path === 'metadata.width' && e.code === 'INVALID_DIMENSIONS')).toBe(true);
        expect(badMetaAndError.errors.some((e) => e.path === 'metadata.fps' && e.code === 'INVALID_FPS')).toBe(true);
        expect(badMetaAndError.errors.some((e) => e.path === 'metadata.durationInFrames' && e.code === 'INVALID_DURATION')).toBe(true);
        expect(badMetaAndError.errors.some((e) => e.path === 'error.code' && e.code === 'INVALID_ERROR_STATE')).toBe(true);
        expect(badMetaAndError.errors.some((e) => e.path === 'error.message' && e.code === 'INVALID_ERROR_STATE')).toBe(true);
        expect(badMetaAndError.errors.some((e) => e.path === 'error.recoverable' && e.code === 'INVALID_ERROR_STATE')).toBe(true);
        expect(badMetaAndError.errors.some((e) => e.path === 'error.field' && e.code === 'INVALID_ERROR_STATE')).toBe(true);
      }
    });
  });

  describe('assertCompositionDefinition', () => {
    it('returns the validated composition when valid', () => {
      const comp = assertCompositionDefinition<{ title: string }>(makeMinimalComposition());
      expect(comp.inputProps.title).toBe('Orbital Studio');
    });

    it('throws a formatted error naming paths and codes when invalid', () => {
      expect(() => assertCompositionDefinition(makeMinimalComposition({ id: '', width: 0 }))).toThrow(
        /id \[INVALID_ID\].*width \[INVALID_DIMENSIONS\]/,
      );
    });
  });

  describe('createCompositionDefinition', () => {
    it('defaults version to 1 and validates the composition', () => {
      const comp = createCompositionDefinition({
        id: 'intro',
        width: 1080,
        height: 1920,
        fps: 60,
        durationInFrames: 300,
        inputProps: { accent: '#6E56CF' },
        assets: { version: 1, folders: [], assets: [] },
      });

      expect(comp.version).toBe(1);
      expect(comp.fps).toBe(60);
    });

    it('throws when required fields are invalid', () => {
      expect(() =>
        createCompositionDefinition({
          id: '',
          width: 1080,
          height: 1920,
          fps: 60,
          durationInFrames: 300,
          inputProps: {},
          assets: { version: 1, folders: [], assets: [] },
        }),
      ).toThrow(/INVALID_ID/);
    });
  });

  describe('applyCompositionMetadata', () => {
    it('merges dynamic metadata onto a copy without mutating base', () => {
      const base: CompositionDefinition<{ title: string }> = createCompositionDefinition({
        id: 'dynamic-scene',
        width: 1920,
        height: 1080,
        fps: 30,
        durationInFrames: 300,
        inputProps: { title: 'Initial' },
        assets: { version: 1, folders: [], assets: [] },
      });

      const applied = applyCompositionMetadata(base, {
        width: 1080,
        height: 1920,
        durationInFrames: 600,
        fonts: [{ family: 'Inter', required: true }],
      });

      expect(applied.ok).toBe(true);
      if (applied.ok) {
        expect(applied.value.width).toBe(1080);
        expect(applied.value.height).toBe(1920);
        expect(applied.value.durationInFrames).toBe(600);
        expect(applied.value.fonts).toEqual([{ family: 'Inter', required: true }]);
        expect(applied.value.metadata?.durationInFrames).toBe(600);
      }
      expect(base.width).toBe(1920);
      expect(base.durationInFrames).toBe(300);
    });

    it('returns validation errors when metadata overrides are invalid', () => {
      const base = createCompositionDefinition({
        id: 'dynamic-scene',
        width: 1920,
        height: 1080,
        fps: 30,
        durationInFrames: 300,
        inputProps: {},
        assets: { version: 1, folders: [], assets: [] },
      });

      const applied = applyCompositionMetadata(base, {
        fps: -5,
        durationInFrames: 0,
      });

      expect(applied.ok).toBe(false);
      if (!applied.ok) {
        expect(applied.errors.some((e) => e.path === 'fps' && e.code === 'INVALID_FPS')).toBe(true);
        expect(applied.errors.some((e) => e.path === 'durationInFrames' && e.code === 'INVALID_DURATION')).toBe(true);
      }
    });
  });
});
