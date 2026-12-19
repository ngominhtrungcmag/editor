/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const scheme = "orbital-tauri2";
const flow = "checkout";
const params = new URLSearchParams(location.search);
const hasFragment = Boolean(location.hash);
history.replaceState(null, "", location.pathname);

function callbackParams() {
  const state = params.get("state");
  if (hasFragment || !state || state.length !== 32 || /[^0-9a-f]/.test(state)) return null;
  if (flow === "auth") {
    const code = params.get("code");
    return params.size === 2 && code && code.length <= 1024 && !/[^A-Za-z0-9._~-]/.test(code)
      ? new URLSearchParams({ code, state }) : null;
  }
  const status = params.get("status");
  if (status === "cancel" && params.size === 2) return new URLSearchParams({ status, state });
  if (status !== "success" || params.size !== 3) return null;
  const plan = params.get("plan");
  const credits = params.get("credits");
  if (["pro", "plus", "max"].includes(plan)) return new URLSearchParams({ status, plan, state });
  if (["1000", "2000", "5000", "10000", "25000"].includes(credits)) return new URLSearchParams({ status, credits, state });
  return null;
}

const callback = callbackParams();
if (callback) {
  const link = document.getElementById("open-app");
  link.href = `${scheme}://${flow}/callback?${callback}`;
  link.hidden = false;
  document.getElementById("status").textContent = flow === "auth"
    ? "Return to Orbital Studio to finish signing in."
    : "Return to Orbital Studio to view checkout.";
}
