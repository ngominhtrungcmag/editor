/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { AuthClient } from "@supabase/supabase-js";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("../../apps/desktop-tauri2/public/auth/tauri-callback.js", import.meta.url), "utf8");
const state = "0123456789abcdef0123456789abcdef";

function load(search, hash = "", flow = "auth", scheme = "orbital-tauri2") {
  const link = { hidden: true };
  const status = {};
  const location = { pathname: "/auth/tauri-callback.html", search, hash };
  const relay = script.replace('const flow = "auth";', `const flow = "${flow}";`)
    .replace('const scheme = "orbital-tauri2";', `const scheme = "${scheme}";`);
  runInNewContext(relay, {
    URLSearchParams,
    location,
    history: { replaceState: (_data, _title, path) => {
      assert.equal(path, location.pathname);
      location.search = location.hash = "";
    } },
    document: { getElementById: (id) => id === "open-app" ? link : status },
  });
  assert.equal(location.search, "");
  assert.equal(location.hash, "");
  return link;
}

test("forwards only a code and state to the dedicated Tauri scheme", () => {
  assert.deepEqual(load(`?state=${state}&code=test-code`), {
    hidden: false,
    href: `orbital-tauri2://auth/callback?code=test-code&state=${state}`,
  });
});

test("leaves malformed, duplicate and fragment callbacks inactive", () => {
  for (const [search, hash] of [
    ["?code=test"],
    [`?state=${state}&code=test&code=duplicate`],
    [`?state=${state}&code=test%0a`],
    [`?state=${state}&access_token=test`],
    [`?state=${state}&code=test`, "#access_token=test"],
  ]) {
    assert.deepEqual(load(search, hash), { hidden: true });
  }
});

test("relays only the state-bound checkout schema for the selected scheme", () => {
  for (const credits of [1000, 2000, 5000, 10000, 25000]) {
    assert.deepEqual(load(`?status=success&credits=${credits}&state=${state}`, "", "checkout", "diffusion"), {
      hidden: false, href: `diffusion://checkout/callback?status=success&credits=${credits}&state=${state}`,
    });
  }
  for (const query of ["status=success&credits=20", "status=success&plan=pro&credits=1000", "status=cancel&plan=pro"]) {
    assert.deepEqual(load(`?${query}&state=${state}`, "", "checkout"), { hidden: true });
  }
});

test("PKCE generates an S256 challenge and exchanges the returned code against the mock only", async () => {
  const storage = new Map();
  let challenge;
  let exchanges = 0;
  const client = new AuthClient({
    url: "https://auth.fixture.invalid",
    flowType: "pkce",
    autoRefreshToken: false,
    detectSessionInUrl: false,
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    fetch: async (input, options) => {
      assert.equal(String(input), "https://auth.fixture.invalid/token?grant_type=pkce");
      const { auth_code, code_verifier } = JSON.parse(options.body);
      assert.equal(auth_code, "fixture-code");
      assert.equal(createHash("sha256").update(code_verifier).digest("base64url"), challenge);
      exchanges++;
      return Response.json({ msg: "synthetic exchange ended" }, { status: 400 });
    },
  });
  const redirectTo = `https://app.diffusion.studio/auth/tauri2-callback.html?state=${state}`;
  const started = await client.signInWithOAuth({ provider: "google", options: { redirectTo, skipBrowserRedirect: true } });
  assert.equal(started.error, null);
  const url = new URL(started.data.url);
  assert.equal(url.origin, "https://auth.fixture.invalid");
  assert.equal(url.searchParams.get("redirect_to"), redirectTo);
  assert.equal(url.searchParams.get("code_challenge_method"), "s256");
  challenge = url.searchParams.get("code_challenge");
  assert.ok(challenge);
  assert.equal(url.searchParams.has("code_verifier"), false);
  const callback = new URL(load(`?code=fixture-code&state=${state}`).href);
  await client.exchangeCodeForSession(callback.searchParams.get("code"));
  assert.equal(exchanges, 1);
  assert.ok(![...storage.keys()].some((key) => key.endsWith("code-verifier")));
});
