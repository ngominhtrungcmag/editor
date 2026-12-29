/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the tools and the editor's IPC ask of the production engine. Each
// method throws a DapiError when it cannot; approvals confirm with the person
// themselves, and `stateHash` names the state they were shown.

import type { ToolArgs, ToolResult } from "@orbital/dapi";

/** A production as the editor shows it. */
export type ProductionView = Record<string, unknown>;

export type ProductionApi = {
  view(dir: string, productionId?: string): Promise<ProductionView>;
  run(args: ToolArgs<"production"> & { dir: string }, signal: AbortSignal): Promise<ToolResult<"production">>;
  shot(args: ToolArgs<"shot"> & { dir: string }, signal: AbortSignal): Promise<ToolResult<"shot">>;
  approvePlan(dir: string, stateHash: string, productionId?: string): Promise<ProductionView>;
  approveShot(dir: string, shotId: string, stateHash: string, approve: boolean, productionId?: string): Promise<ProductionView>;
  approveFinal(dir: string, stateHash: string, productionId?: string): Promise<ProductionView>;
  grantRetries(dir: string, shotId: string, stateHash: string, productionId?: string): Promise<ProductionView>;
  restoreCheckpoint(dir: string, checkpointId: string, stateHash: string, productionId?: string): Promise<ProductionView>;
  /** The bytes of an artifact of this project, rehashed. */
  readEvidence(dir: string, evidenceId: string): Promise<Uint8Array>;
};
