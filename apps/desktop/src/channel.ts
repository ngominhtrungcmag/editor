/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { MCP_BETA_PORT, MCP_PORT } from "@orbital/dapi";

export type OrbitalChannel = 'beta' | 'stable';

/** Derives the runtime channel from Electron's packaged semver. */
export function channelFromVersion(version: string): OrbitalChannel {
  return version.includes('-') ? 'beta' : 'stable';
}

export function protocolForChannel(channel: OrbitalChannel): 'diffusion' | 'diffusion-beta' {
  return channel === 'beta' ? 'diffusion-beta' : 'diffusion';
}

export function mcpPortForChannel(channel: OrbitalChannel): number {
  return channel === 'beta' ? MCP_BETA_PORT : MCP_PORT;
}

