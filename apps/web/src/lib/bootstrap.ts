/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

async function bootstrap(): Promise<void> {
  try {
    await import("../index");
  } catch (error) {
    console.error("orbital-boot: module initialization failed", error);
    throw error;
  }
}

void bootstrap();
