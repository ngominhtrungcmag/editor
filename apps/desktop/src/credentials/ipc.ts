/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { IpcMainEvent, WebContents } from "electron";
import { MAIN_CHANNELS } from "../main-channels";
import type { mainBridge } from "../main-manager";
import { isCredentialProvider } from "./vault";
import type { CredentialProvider, CredentialVault } from "./vault";

export function trustedSender(event: IpcMainEvent, contents: WebContents | undefined, appUrl: string): boolean {
  const frame = event.senderFrame;
  return !!frame && event.sender === contents && frame === contents.mainFrame && frame.url.split("#", 1)[0] === appUrl;
}

export function providerRequest(value: unknown, fields: string[]): Record<string, unknown> & { provider: CredentialProvider } {
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const data = value as Record<string, unknown>;
    const keys = Object.keys(data);
    if (keys.length === fields.length + 1 && Object.hasOwn(data, "provider") &&
        fields.every((field) => Object.hasOwn(data, field)) && isCredentialProvider(data.provider)) {
      return { ...data, provider: data.provider };
    }
  }
  throw new Error("Invalid credential request");
}

export function registerCredentialIpc(
  bridge: Pick<typeof mainBridge, "handle">,
  vault: CredentialVault,
  getContents: (event: Parameters<typeof trustedSender>[0]) => WebContents | undefined,
  appUrl: string,
): void {
  function authorize(event: IpcMainEvent) {
    if (!trustedSender(event, getContents(event), appUrl)) throw new Error("Untrusted credential request");
  }

  bridge.handle(MAIN_CHANNELS.CREDENTIALS_STATUS, (request, event) => {
    authorize(event);
    if (request !== undefined) throw new Error("Invalid credential request");
    return vault.status();
  });
  bridge.handle(MAIN_CHANNELS.CREDENTIALS_SAVE, (request, event) => {
    authorize(event);
    const { provider, key } = providerRequest(request, ["key"]);
    if (typeof key !== "string") throw new Error("Invalid credential request");
    return vault.save(provider, key);
  });
  bridge.handle(MAIN_CHANNELS.CREDENTIALS_ENABLE, (request, event) => {
    authorize(event);
    const { provider, enabled } = providerRequest(request, ["enabled"]);
    if (typeof enabled !== "boolean") throw new Error("Invalid credential request");
    return vault.enable(provider, enabled);
  });
  bridge.handle(MAIN_CHANNELS.CREDENTIALS_REMOVE, (request, event) => {
    authorize(event);
    return vault.remove(providerRequest(request, []).provider);
  });
  bridge.handle(MAIN_CHANNELS.CREDENTIALS_AGENT_ACCESS, (request, event) => {
    authorize(event);
    const { provider, allowed } = providerRequest(request, ["allowed"]);
    if (typeof allowed !== "boolean") throw new Error("Invalid credential request");
    return vault.setAgentAccess(provider, allowed);
  });
}
