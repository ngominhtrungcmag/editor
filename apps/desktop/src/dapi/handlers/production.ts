/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { isAbsolute } from "node:path";
import { DapiError } from "@orbital/dapi";
import { getProject } from "../../projects";

import type { MainContext, MainHandler } from "../handler";

/** The named folder, or the session's project as renderer tools find it; either way a project folder. */
async function projectDir(named: string | undefined, ctx: MainContext): Promise<string> {
  const dir = named ?? ctx.sessionProject();
  if (!isAbsolute(dir) || !(await getProject(dir).catch(() => null))) {
    throw new DapiError("no-project", `${dir} is not a project folder (absolute path).`);
  }
  return dir;
}

export const production: MainHandler<"production"> = async (args, ctx) =>
  ctx.production.run({ ...args, dir: await projectDir(args.dir, ctx) }, ctx.signal);

export const shot: MainHandler<"shot"> = async (args, ctx) =>
  ctx.production.shot({ ...args, dir: await projectDir(args.dir, ctx) }, ctx.signal);
