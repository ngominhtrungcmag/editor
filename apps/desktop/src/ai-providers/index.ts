/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createProviderRegistry } from "@diffusionstudio/ai-providers";
import { getProviderCredential } from "../credentials";
import { ByokGateway } from "./gateway";

import type { GatewayDeps } from "./gateway";

export { deliver } from "./deliver";
export { ByokGateway } from "./gateway";
export type { ByokResult, ByokSource } from "./gateway";

/** The app's gateway: real providers, the vault's keys. */
export function createByokGateway(importOutputs: GatewayDeps["importOutputs"]): ByokGateway {
  return new ByokGateway({ registry: createProviderRegistry(), credential: getProviderCredential, importOutputs });
}
