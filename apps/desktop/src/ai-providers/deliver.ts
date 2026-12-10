/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { present } from "../dapi/present";

import type { ByokJobView, GenerationResult } from "@diffusionstudio/dapi";
import type { ByokGateway, ByokResult } from "./gateway";

/**
 * The job as a caller sees it. A disk job's bytes are written by the same
 * presenter local-model jobs use, to the same place, then released.
 */
export async function deliver(gateway: ByokGateway, { job, files, saveTo }: ByokResult): Promise<ByokJobView> {
  if (!files) return job;
  const written = await present("job", {}, {
    job: { ...job, assets: files.map(({ filename, bytes }) => ({ filename, bytes })) },
    saveTo,
  } satisfies GenerationResult);
  const delivered = written.output as ByokJobView;
  gateway.delivered(job.id, delivered.assets);
  return delivered;
}
