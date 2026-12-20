/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { canAccessLocalEditor, getCapabilities } from './local-mode';

describe('local-only mode and OAuth capabilities (S9-01)', () => {
  it('allows signed-out users to open, edit, preview, capture, and render without OAuth', () => {
    expect(canAccessLocalEditor()).toBe(true);
    expect(getCapabilities(false)).toEqual({
      open: true,
      edit: true,
      preview: true,
      capture: true,
      render: true,
      identity: false,
      sync: false,
    });
  });

  it('adds only identity and sync when authenticated via OAuth', () => {
    expect(getCapabilities(true)).toEqual({
      open: true,
      edit: true,
      preview: true,
      capture: true,
      render: true,
      identity: true,
      sync: true,
    });
  });
});
