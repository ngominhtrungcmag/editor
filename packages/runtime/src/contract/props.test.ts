/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { createCompositionDefinition } from './composition';
import {
  parseInputPropsJson,
  resolveDynamicMetadata,
  serializeInputProps,
} from './props';

function makeBaseComposition() {
  return createCompositionDefinition({
    id: 'HeroIntro',
    width: 1920,
    height: 1080,
    fps: 30,
    durationInFrames: 90,
    inputProps: { title: 'Default', theme: 'light' },
    assets: { version: 1, folders: [], assets: [] },
  });
}

describe('input props and dynamic metadata (S5-03)', () => {
  it('parses valid JSON props and returns structured errors for invalid JSON', () => {
    expect(parseInputPropsJson('{"title":"Hello","count":3}')).toEqual({
      ok: true,
      value: { title: 'Hello', count: 3 },
    });
    expect(parseInputPropsJson('[1, "two", true]')).toEqual({
      ok: true,
      value: [1, 'two', true],
    });
    expect(parseInputPropsJson('null')).toEqual({ ok: true, value: null });

    const invalid = parseInputPropsJson('{title: bad}');
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error).toBeInstanceOf(Error);
      expect(invalid.error.message).toMatch(/Invalid input props JSON/);
    }
  });

  it('serializes input props for round-trip restore and rejects undefined or circular values', () => {
    const props = { title: 'Launch', tags: ['v1', 'beta'], nested: { ok: true } };
    const serialized = serializeInputProps(props);
    const parsed = parseInputPropsJson(serialized);
    expect(parsed).toEqual({ ok: true, value: props });

    expect(() => serializeInputProps(undefined)).toThrow(/undefined/i);

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => serializeInputProps(circular)).toThrow(/Failed to serialize input props/);
  });

  it('applies inputProps and async resolveMetadata without mutating base composition', async () => {
    const base = makeBaseComposition();

    const resolved = await resolveDynamicMetadata(base, {
      inputProps: { title: 'Dynamic Title', slides: 4 },
      resolveMetadata: async (props) => {
        const record = props as { title: string; slides: number };
        return {
          width: 1080,
          height: 1920,
          fps: 60,
          durationInFrames: record.slides * 30,
          fonts: [{ family: 'Inter', weight: 700, style: 'normal' }],
          inputProps: { ...record, resolvedAtBuild: true },
        };
      },
    });

    expect(resolved.width).toBe(1080);
    expect(resolved.height).toBe(1920);
    expect(resolved.fps).toBe(60);
    expect(resolved.durationInFrames).toBe(120);
    expect(resolved.fonts).toEqual([{ family: 'Inter', weight: 700, style: 'normal' }]);
    expect(resolved.inputProps).toEqual({
      title: 'Dynamic Title',
      slides: 4,
      resolvedAtBuild: true,
    });

    // Base composition remains untouched
    expect(base.width).toBe(1920);
    expect(base.durationInFrames).toBe(90);
    expect(base.inputProps).toEqual({ title: 'Default', theme: 'light' });
  });

  it('throws descriptive errors when resolveMetadata fails or returns invalid metadata', async () => {
    const base = makeBaseComposition();

    await expect(
      resolveDynamicMetadata(base, {
        resolveMetadata: async () => {
          throw new Error('Remote manifest unreachable');
        },
      }),
    ).rejects.toThrow(/Failed to resolve dynamic composition metadata: Remote manifest unreachable/);

    await expect(
      resolveDynamicMetadata(base, {
        resolveMetadata: () => ({ durationInFrames: -10 }),
      }),
    ).rejects.toThrow(/Invalid dynamic composition metadata:.*INVALID_DURATION/);
  });
});
