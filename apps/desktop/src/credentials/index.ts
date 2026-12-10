/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { app, safeStorage } from "electron";
import { join } from "node:path";
import { CredentialVault } from "./vault";
import type { CredentialProvider } from "./vault";

let vault: CredentialVault | undefined;

export function credentialVault(): CredentialVault {
  return vault ??= new CredentialVault(join(app.getPath("userData"), "credentials.vault"), safeStorage);
}

export function getProviderCredential(provider: CredentialProvider, source: "desktop" | "local-agent"): Promise<string | null> {
  return credentialVault().getCredential(provider, source);
}
