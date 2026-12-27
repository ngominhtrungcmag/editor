/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from "vitest";

import { formatTokens } from "./format-tokens";

it("rounds token counts without ever showing 1000K", () => {
  expect([0, 999, 1000, 84_400, 999_499, 999_500, 1_240_000].map(formatTokens)).toEqual(["0", "999", "1K", "84K", "999K", "1.0M", "1.2M"]);
});
