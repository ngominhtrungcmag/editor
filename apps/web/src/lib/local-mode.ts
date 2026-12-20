/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export type OrbitalCapabilities = {
  open: true;
  edit: true;
  preview: true;
  capture: true;
  render: true;
  identity: boolean;
  sync: boolean;
};

/**
 * Local-only mode always grants open, edit, preview, capture, and render;
 * optional OAuth only adds identity and sync.
 */
export function getCapabilities(isAuthenticated: boolean): OrbitalCapabilities {
  return {
    open: true,
    edit: true,
    preview: true,
    capture: true,
    render: true,
    identity: isAuthenticated,
    sync: isAuthenticated,
  };
}

/** Signed-out users can always access the local editor without logging in. */
export function canAccessLocalEditor(): true {
  return true;
}
