/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("../../apps/desktop-tauri2/public/auth/tauri-callback.js", import.meta.url), "utf8");
const state = "0123456789abcdef0123456789abcdef";

function load(search, hash = "") {
  const link = { hidden: true };
  const status = {};
  const location = { pathname: "/auth/tauri-callback.html", search, hash };
  runInNewContext(script, {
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
