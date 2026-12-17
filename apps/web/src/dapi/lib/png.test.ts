/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from "vitest";

import { dataUrlToBytes } from "./png";

it.each(["data:image/png;base64,AID/", "AID/"])("decodes zero and high bytes from %s", (dataUrl) => {
  expect(dataUrlToBytes(dataUrl)).toEqual(Uint8Array.of(0, 128, 255));
});

it("returns an empty array for an empty payload", () => {
  expect(dataUrlToBytes("data:image/png;base64,")).toEqual(new Uint8Array(0));
});

it("propagates the decoding error for an invalid payload", () => {
  expect(() => dataUrlToBytes("data:image/png;base64,!")).toThrow(
    expect.objectContaining({ name: "InvalidCharacterError" }),
  );
});
