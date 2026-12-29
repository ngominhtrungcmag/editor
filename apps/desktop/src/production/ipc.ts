/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { trustedSender } from "../credentials/ipc";
import { MAIN_CHANNELS } from "../main-channels";

import type { IpcMainEvent, WebContents } from "electron";
import type { mainBridge } from "../main-manager";
import type { ProductionApi } from "./api";

type Request = { dir: string; productionId?: string; shotId: string; stateHash: string; checkpointId: string; evidenceId: string; approve: boolean };

/** The request, when it has exactly these fields; `approve` is a boolean, every other one a string. */
function fields(value: unknown, required: string[], optional: string[] = []): Request {
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const data = value as Record<string, unknown>;
    const valid = (key: string) => typeof data[key] === (key === "approve" ? "boolean" : "string") && data[key] !== "";
    if (required.every(valid) && Object.keys(data).every((key) => required.includes(key) || (optional.includes(key) && (data[key] === undefined || valid(key))))) {
      return data as never;
    }
  }
  throw new Error("Invalid production request");
}

/**
 * The editor's side of the harness, the only way to approve, grant retries or
 * restore. Only the app's own editor window may call, and only about the
 * project it has open.
 */
export function registerProductionIpc(
  bridge: Pick<typeof mainBridge, "handle">,
  production: ProductionApi,
  getContents: (event: IpcMainEvent) => WebContents | undefined,
  appUrl: string,
  /** The folder of the project at `dir` when the sender's window has it open. */
  openDir: (event: IpcMainEvent, dir: string) => string | null,
): void {
  function authorize(event: IpcMainEvent): void {
    if (!trustedSender(event, getContents(event), appUrl)) throw new Error("Untrusted production request");
  }
  function request(event: IpcMainEvent, value: unknown, extra: string[] = []) {
    authorize(event);
    const data = fields(value, ["dir", ...extra], ["productionId"]);
    const dir = openDir(event, data.dir);
    if (!dir) throw new Error("That project is not open in this window");
    return { ...data, dir };
  }

  bridge.handle(MAIN_CHANNELS.PRODUCTION_VIEW, (value, event) => {
    const { dir, productionId } = request(event, value);
    return production.view(dir, productionId);
  });
  bridge.handle(MAIN_CHANNELS.PRODUCTION_APPROVE_PLAN, (value, event) => {
    const { dir, stateHash, productionId } = request(event, value, ["stateHash"]);
    return production.approvePlan(dir, stateHash, productionId);
  });
  bridge.handle(MAIN_CHANNELS.PRODUCTION_APPROVE_SHOT, (value, event) => {
    const { dir, shotId, stateHash, approve, productionId } = request(event, value, ["shotId", "stateHash", "approve"]);
    return production.approveShot(dir, shotId, stateHash, approve, productionId);
  });
  bridge.handle(MAIN_CHANNELS.PRODUCTION_APPROVE_FINAL, (value, event) => {
    const { dir, stateHash, productionId } = request(event, value, ["stateHash"]);
    return production.approveFinal(dir, stateHash, productionId);
  });
  bridge.handle(MAIN_CHANNELS.PRODUCTION_GRANT_RETRIES, (value, event) => {
    const { dir, shotId, stateHash, productionId } = request(event, value, ["shotId", "stateHash"]);
    return production.grantRetries(dir, shotId, stateHash, productionId);
  });
  bridge.handle(MAIN_CHANNELS.PRODUCTION_RESTORE_CHECKPOINT, (value, event) => {
    const { dir, checkpointId, stateHash, productionId } = request(event, value, ["checkpointId", "stateHash"]);
    return production.restoreCheckpoint(dir, checkpointId, stateHash, productionId);
  });
  bridge.handle(MAIN_CHANNELS.PRODUCTION_READ_EVIDENCE, async (value, event) => {
    const { dir, evidenceId } = request(event, value, ["evidenceId"]);
    return { bytes: await production.readEvidence(dir, evidenceId) };
  });
}
