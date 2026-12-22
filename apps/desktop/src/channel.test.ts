/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { channelFromVersion, mcpPortForChannel, protocolForChannel } from './channel';

describe('Orbital channel metadata', () => {
  it.each([
    ['0.216.4-beta.1', 'beta', 'diffusion-beta'],
    ['0.216.4-beta.1+build.7', 'beta', 'diffusion-beta'],
    ['0.216.4', 'stable', 'diffusion'],
  ] as const)('maps %s to the isolated %s protocol', (version, channel, protocol) => {
    expect(channelFromVersion(version)).toBe(channel);
    expect(protocolForChannel(channelFromVersion(version))).toBe(protocol);
    expect(mcpPortForChannel(channelFromVersion(version))).toBe(channel === 'beta' ? 3275 : 3274);
  });

  it('does not classify a malformed prerelease-like suffix as stable', () => {
    expect(channelFromVersion('0.216.4-')).toBe('beta');
    expect(protocolForChannel('beta')).toBe('diffusion-beta');
  });
});

