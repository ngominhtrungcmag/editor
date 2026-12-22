/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { resolveMeterSlots } from './meter-layers';

const auto = (layer?: string) => ({ layer, pinned: false });
const pinned = (layer: string) => ({ layer, pinned: true });
const layers = ['ending', 'whoosh', 'room', 'music', 'voice'];

describe('resolveMeterSlots', () => {
  it('starts on the layers that sound, not the topmost ones', () => {
    const slots = resolveMeterSlots(layers, ['room', 'music', 'voice'], auto('whoosh'), auto('ending'));
    expect(slots).toEqual({ left: auto('music'), right: auto('room') });
  });

  it('moves only the slot whose layer went silent', () => {
    const slots = resolveMeterSlots(layers, ['music', 'voice'], auto('music'), auto('room'));
    expect(slots).toEqual({ left: auto('music'), right: auto('voice') });
  });

  it('keeps a layer chosen by hand through silence', () => {
    const slots = resolveMeterSlots(layers, ['music', 'voice'], pinned('whoosh'), auto('music'));
    expect(slots).toEqual({ left: pinned('whoosh'), right: auto('music') });
  });

  it('keeps its layers while nothing else sounds', () => {
    const slots = resolveMeterSlots(layers, ['voice'], auto('music'), auto('voice'));
    expect(slots).toEqual({ left: auto('music'), right: auto('voice') });
  });

  it('replaces a chosen layer that no longer exists', () => {
    const slots = resolveMeterSlots(['music', 'voice'], [], pinned('whoosh'), auto('ending'));
    expect(slots).toEqual({ left: auto('voice'), right: auto('music') });
  });

  it('never shows one layer on both meters', () => {
    expect(resolveMeterSlots(['voice'], ['voice'], auto(), auto()))
      .toEqual({ left: auto(), right: auto('voice') });
  });
});
