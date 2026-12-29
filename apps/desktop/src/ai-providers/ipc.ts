/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { isAbsolute } from "node:path";
import { BYOK_JOB_PREFIX, isByokProvider } from "@orbital/dapi";
import { supportsByokSocket } from "@orbital/dapi/byok-socket";
import { MAIN_CHANNELS } from "../main-channels";
import { providerRequest, trustedSender } from "../credentials/ipc";
import { deliver } from "./deliver";

import type { IpcMainEvent, WebContents } from "electron";
import type { ByokTarget } from "@orbital/dapi";
import type { mainBridge } from "../main-manager";
import type { ByokGateway } from "./gateway";

const invalid = () => new Error("Invalid BYOK request");

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) throw invalid();
  return value as Record<string, unknown>;
}

function plain(value: unknown, keys: string[], optional: string[] = []): Record<string, unknown> {
  const data = record(value);
  const allowed = [...keys, ...optional];
  if (Object.keys(data).some((key) => !allowed.includes(key)) || !keys.every((key) => Object.hasOwn(data, key))) throw invalid();
  return data;
}

const absolute = (value: unknown): value is string => typeof value === "string" && isAbsolute(value) && !value.includes("\0");

function target(value: unknown): ByokTarget {
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind === "library") {
    const { projectDir, path } = plain(value, ["kind", "projectDir", "path"]);
    if (!absolute(projectDir) || (path !== null && typeof path !== "string")) throw invalid();
    return { kind, projectDir, path };
  }
  if (kind === "disk") {
    const { path } = plain(value, ["kind", "path"]);
    if (path !== null && !absolute(path)) throw invalid();
    return { kind, path };
  }
  throw invalid();
}

/** The desktop UI's own BYOK calls: its key, "desktop" source, and only from the app's top frame. */
export function registerByokIpc(
  bridge: Pick<typeof mainBridge, "handle">,
  gateway: ByokGateway,
  getContents: (event: Parameters<typeof trustedSender>[0]) => WebContents | undefined,
  appUrl: string,
  agentListening: () => boolean = () => false,
): void {
  const authorize = (event: IpcMainEvent) => {
    if (!trustedSender(event, getContents(event), appUrl)) throw new Error("Untrusted BYOK request");
  };

  bridge.handle(MAIN_CHANNELS.BYOK_GENERATE, async (request, event) => {
    authorize(event);
    const data = plain(request, ["provider", "input", "target"]);
    if (!isByokProvider(data.provider)) throw invalid();
    const input = record(data.input);
    // The editor's input images: bytes and type, and the library path they came from; the gateway and adapter check the rest.
    if (input.images !== undefined) {
      if (!Array.isArray(input.images) || input.images.length > 8) throw invalid();
      for (const image of input.images) {
        const { src } = plain(image, ["bytes", "mediaType"], ["src"]);
        if (src !== undefined && typeof src !== "string") throw invalid();
      }
    }
    const bound = target(data.target);
    const result = await gateway.submit({ provider: data.provider, args: input, source: "desktop", target: () => Promise.resolve(bound) });
    return deliver(gateway, result);
  });
  bridge.handle(MAIN_CHANNELS.BYOK_JOB, async (request, event) => {
    authorize(event);
    const { id, cancel } = plain(request, ["id"], ["cancel"]);
    if (typeof id !== "string" || !id.startsWith(BYOK_JOB_PREFIX) || (cancel !== undefined && typeof cancel !== "boolean")) throw invalid();
    return deliver(gateway, await gateway.job(id, "desktop", { cancel }));
  });
  bridge.handle(MAIN_CHANNELS.BYOK_DIAGNOSTICS, (request, event) => {
    authorize(event);
    if (request !== undefined) throw invalid();
    return gateway.diagnostics("desktop");
  });
  bridge.handle(MAIN_CHANNELS.BYOK_JOBS, (request, event) => {
    authorize(event);
    if (request !== undefined) throw invalid();
    return gateway.list("desktop");
  });
  bridge.handle(MAIN_CHANNELS.BYOK_AGENT_STATUS, (request, event) => {
    authorize(event);
    if (request !== undefined) throw invalid();
    return { supported: supportsByokSocket(), listening: agentListening() };
  });
  bridge.handle(MAIN_CHANNELS.CREDENTIALS_TEST, async (request, event) => {
    authorize(event);
    return { result: await gateway.validateCredential(providerRequest(request, []).provider) };
  });
}
