/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const params = new URLSearchParams(location.search);
const hasFragment = Boolean(location.hash);
history.replaceState(null, "", location.pathname);

const code = params.get("code");
const state = params.get("state");
if (!hasFragment && params.size === 2 && code && code.length <= 1024 && !/[^A-Za-z0-9._~-]/.test(code)
  && state && state.length === 32 && !/[^0-9a-f]/.test(state)) {
  const link = document.getElementById("open-app");
  link.href = `orbital-tauri2://auth/callback?${new URLSearchParams({ code, state })}`;
  link.hidden = false;
  document.getElementById("status").textContent = "Return to Orbital Studio to finish signing in.";
}
