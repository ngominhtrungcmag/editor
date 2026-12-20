/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { isAssetRecord, type Manifest } from '@orbital/assets';

export const COMPOSITION_CONTRACT_VERSION = 1 as const;

export type AssetManifest = Manifest;

export type FontRequirement = {
  family: string;
  weight?: number | string;
  style?: 'normal' | 'italic' | 'oblique';
  src?: string;
  required?: boolean;
};

export type CompositionMetadata = {
  width?: number;
  height?: number;
  fps?: number;
  durationInFrames?: number;
  inputProps?: unknown;
  fonts?: FontRequirement[];
  assets?: AssetManifest;
};

export type CompositionMetadataResolver = (
  inputProps: unknown,
) => CompositionMetadata | Promise<CompositionMetadata>;

export type CompositionErrorCode =
  | 'INVALID_COMPOSITION'
  | 'INVALID_CONTRACT_VERSION'
  | 'INVALID_ID'
  | 'INVALID_DIMENSIONS'
  | 'INVALID_FPS'
  | 'INVALID_DURATION'
  | 'INVALID_INPUT_PROPS'
  | 'INVALID_ASSETS'
  | 'INVALID_FONTS'
  | 'INVALID_METADATA'
  | 'INVALID_ERROR_STATE'
  | 'METADATA_RESOLUTION_FAILED'
  | 'ASSET_UNAVAILABLE'
  | 'FONT_UNAVAILABLE'
  | 'RENDER_ERROR';

export type CompositionErrorState = {
  code: CompositionErrorCode | string;
  message: string;
  recoverable?: boolean;
  field?: string;
  details?: unknown;
};

export type CompositionDefinition<TProps = unknown> = {
  version: typeof COMPOSITION_CONTRACT_VERSION;
  id: string;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  inputProps: TProps;
  assets: AssetManifest;
  fonts?: FontRequirement[];
  metadata?: CompositionMetadata;
  error?: CompositionErrorState | null;
};

export type CompositionValidationIssue = {
  path: string;
  code: CompositionErrorCode;
  message: string;
};

export type CompositionValidationResult<TProps = unknown> =
  | { ok: true; value: CompositionDefinition<TProps> }
  | { ok: false; errors: CompositionValidationIssue[] };

const FONT_STYLES = new Set<FontRequirement['style']>(['normal', 'italic', 'oblique']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value > 0;
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function validateAssetManifest(
  input: unknown,
  basePath: string,
  issues: CompositionValidationIssue[],
): void {
  if (!isPlainObject(input)) {
    issues.push({
      path: basePath,
      code: 'INVALID_ASSETS',
      message: 'assets must be a plain object manifest',
    });
    return;
  }

  if (!isPositiveInteger(input.version)) {
    issues.push({
      path: `${basePath}.version`,
      code: 'INVALID_ASSETS',
      message: 'assets.version must be a positive integer',
    });
  }

  if (!Array.isArray(input.folders) || !input.folders.every((folder) => typeof folder === 'string')) {
    issues.push({
      path: `${basePath}.folders`,
      code: 'INVALID_ASSETS',
      message: 'assets.folders must be an array of strings',
    });
  }

  if (!Array.isArray(input.assets)) {
    issues.push({
      path: `${basePath}.assets`,
      code: 'INVALID_ASSETS',
      message: 'assets.assets must be an array',
    });
    return;
  }

  for (let i = 0; i < input.assets.length; i++) {
    if (!isAssetRecord(input.assets[i])) {
      issues.push({
        path: `${basePath}.assets[${i}]`,
        code: 'INVALID_ASSETS',
        message: 'asset record must include non-empty id, path, source, type, and mimeType strings',
      });
    }
  }
}

function validateFontRequirements(
  input: unknown,
  basePath: string,
  issues: CompositionValidationIssue[],
): void {
  if (!Array.isArray(input)) {
    issues.push({
      path: basePath,
      code: 'INVALID_FONTS',
      message: 'fonts must be an array',
    });
    return;
  }

  for (let i = 0; i < input.length; i++) {
    const item = input[i];
    const itemPath = `${basePath}[${i}]`;
    if (!isPlainObject(item)) {
      issues.push({
        path: itemPath,
        code: 'INVALID_FONTS',
        message: 'font requirement must be a plain object',
      });
      continue;
    }

    if (!isNonEmptyString(item.family)) {
      issues.push({
        path: `${itemPath}.family`,
        code: 'INVALID_FONTS',
        message: 'font family must be a non-empty string',
      });
    }

    if (
      item.weight !== undefined
      && !isPositiveFiniteNumber(item.weight)
      && !isNonEmptyString(item.weight)
    ) {
      issues.push({
        path: `${itemPath}.weight`,
        code: 'INVALID_FONTS',
        message: 'font weight must be a positive number or non-empty string',
      });
    }

    if (item.style !== undefined && !FONT_STYLES.has(item.style as FontRequirement['style'])) {
      issues.push({
        path: `${itemPath}.style`,
        code: 'INVALID_FONTS',
        message: "font style must be 'normal', 'italic', or 'oblique'",
      });
    }

    if (item.src !== undefined && !isNonEmptyString(item.src)) {
      issues.push({
        path: `${itemPath}.src`,
        code: 'INVALID_FONTS',
        message: 'font src must be a non-empty string when provided',
      });
    }

    if (item.required !== undefined && typeof item.required !== 'boolean') {
      issues.push({
        path: `${itemPath}.required`,
        code: 'INVALID_FONTS',
        message: 'font required flag must be a boolean',
      });
    }
  }
}

function validateMetadata(
  input: unknown,
  basePath: string,
  issues: CompositionValidationIssue[],
): void {
  if (!isPlainObject(input)) {
    issues.push({
      path: basePath,
      code: 'INVALID_METADATA',
      message: 'metadata must be a plain object',
    });
    return;
  }

  if (input.width !== undefined && !isPositiveInteger(input.width)) {
    issues.push({
      path: `${basePath}.width`,
      code: 'INVALID_DIMENSIONS',
      message: 'metadata.width must be a positive integer',
    });
  }

  if (input.height !== undefined && !isPositiveInteger(input.height)) {
    issues.push({
      path: `${basePath}.height`,
      code: 'INVALID_DIMENSIONS',
      message: 'metadata.height must be a positive integer',
    });
  }

  if (input.fps !== undefined && !isPositiveFiniteNumber(input.fps)) {
    issues.push({
      path: `${basePath}.fps`,
      code: 'INVALID_FPS',
      message: 'metadata.fps must be a positive finite number',
    });
  }

  if (input.durationInFrames !== undefined && !isPositiveInteger(input.durationInFrames)) {
    issues.push({
      path: `${basePath}.durationInFrames`,
      code: 'INVALID_DURATION',
      message: 'metadata.durationInFrames must be a positive integer',
    });
  }

  if (input.assets !== undefined) {
    validateAssetManifest(input.assets, `${basePath}.assets`, issues);
  }

  if (input.fonts !== undefined) {
    validateFontRequirements(input.fonts, `${basePath}.fonts`, issues);
  }
}

function validateErrorState(
  input: unknown,
  basePath: string,
  issues: CompositionValidationIssue[],
): void {
  if (input === null) return;

  if (!isPlainObject(input)) {
    issues.push({
      path: basePath,
      code: 'INVALID_ERROR_STATE',
      message: 'error must be null or a plain object',
    });
    return;
  }

  if (!isNonEmptyString(input.code)) {
    issues.push({
      path: `${basePath}.code`,
      code: 'INVALID_ERROR_STATE',
      message: 'error.code must be a non-empty string',
    });
  }

  if (!isNonEmptyString(input.message)) {
    issues.push({
      path: `${basePath}.message`,
      code: 'INVALID_ERROR_STATE',
      message: 'error.message must be a non-empty string',
    });
  }

  if (input.recoverable !== undefined && typeof input.recoverable !== 'boolean') {
    issues.push({
      path: `${basePath}.recoverable`,
      code: 'INVALID_ERROR_STATE',
      message: 'error.recoverable must be a boolean when provided',
    });
  }

  if (input.field !== undefined && !isNonEmptyString(input.field)) {
    issues.push({
      path: `${basePath}.field`,
      code: 'INVALID_ERROR_STATE',
      message: 'error.field must be a non-empty string when provided',
    });
  }
}

/** Validates an untrusted value against CompositionDefinition v1. */
export function validateCompositionDefinition<TProps = unknown>(
  input: unknown,
): CompositionValidationResult<TProps> {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{
        path: '',
        code: 'INVALID_COMPOSITION',
        message: 'composition must be a plain object',
      }],
    };
  }

  const issues: CompositionValidationIssue[] = [];

  if (input.version !== COMPOSITION_CONTRACT_VERSION) {
    issues.push({
      path: 'version',
      code: 'INVALID_CONTRACT_VERSION',
      message: `version must equal ${COMPOSITION_CONTRACT_VERSION}`,
    });
  }

  if (!isNonEmptyString(input.id)) {
    issues.push({
      path: 'id',
      code: 'INVALID_ID',
      message: 'id must be a non-empty string',
    });
  }

  if (!isPositiveInteger(input.width)) {
    issues.push({
      path: 'width',
      code: 'INVALID_DIMENSIONS',
      message: 'width must be a positive integer',
    });
  }

  if (!isPositiveInteger(input.height)) {
    issues.push({
      path: 'height',
      code: 'INVALID_DIMENSIONS',
      message: 'height must be a positive integer',
    });
  }

  if (!isPositiveFiniteNumber(input.fps)) {
    issues.push({
      path: 'fps',
      code: 'INVALID_FPS',
      message: 'fps must be a positive finite number',
    });
  }

  if (!isPositiveInteger(input.durationInFrames)) {
    issues.push({
      path: 'durationInFrames',
      code: 'INVALID_DURATION',
      message: 'durationInFrames must be a positive integer',
    });
  }

  if (!('inputProps' in input)) {
    issues.push({
      path: 'inputProps',
      code: 'INVALID_INPUT_PROPS',
      message: 'inputProps property is required',
    });
  }

  validateAssetManifest(input.assets, 'assets', issues);

  if (input.fonts !== undefined) {
    validateFontRequirements(input.fonts, 'fonts', issues);
  }

  if (input.metadata !== undefined) {
    validateMetadata(input.metadata, 'metadata', issues);
  }

  if (input.error !== undefined) {
    validateErrorState(input.error, 'error', issues);
  }

  if (issues.length > 0) {
    return { ok: false, errors: issues };
  }

  return { ok: true, value: input as CompositionDefinition<TProps> };
}

/** Asserts that `input` is a valid CompositionDefinition v1, throwing on failure. */
export function assertCompositionDefinition<TProps = unknown>(
  input: unknown,
): CompositionDefinition<TProps> {
  const result = validateCompositionDefinition<TProps>(input);
  if (result.ok) return result.value;

  const formatted = result.errors
    .map((issue) => `${issue.path || '<root>'} [${issue.code}]: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid composition definition: ${formatted}`);
}

/** Constructs and validates a CompositionDefinition v1, defaulting `version` to 1. */
export function createCompositionDefinition<TProps = unknown>(
  input: Omit<CompositionDefinition<TProps>, 'version'> & {
    version?: typeof COMPOSITION_CONTRACT_VERSION;
  },
): CompositionDefinition<TProps> {
  return assertCompositionDefinition<TProps>({
    ...input,
    version: input.version ?? COMPOSITION_CONTRACT_VERSION,
  });
}

/** Applies dynamic metadata overrides onto a copy of `base` and validates the result. */
export function applyCompositionMetadata<TProps = unknown>(
  base: CompositionDefinition<TProps>,
  metadata: CompositionMetadata,
): CompositionValidationResult<TProps> {
  if (!isPlainObject(metadata)) {
    return {
      ok: false,
      errors: [{
        path: 'metadata',
        code: 'INVALID_METADATA',
        message: 'metadata must be a plain object',
      }],
    };
  }

  const merged: Record<string, unknown> = {
    ...base,
    metadata: base.metadata ? { ...base.metadata, ...metadata } : { ...metadata },
  };

  if (metadata.width !== undefined) merged.width = metadata.width;
  if (metadata.height !== undefined) merged.height = metadata.height;
  if (metadata.fps !== undefined) merged.fps = metadata.fps;
  if (metadata.durationInFrames !== undefined) merged.durationInFrames = metadata.durationInFrames;
  if ('inputProps' in metadata && metadata.inputProps !== undefined) {
    merged.inputProps = metadata.inputProps;
  }
  if (metadata.fonts !== undefined) merged.fonts = metadata.fonts;
  if (metadata.assets !== undefined) merged.assets = metadata.assets;

  return validateCompositionDefinition<TProps>(merged);
}
