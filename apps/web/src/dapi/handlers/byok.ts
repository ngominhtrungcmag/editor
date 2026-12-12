/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Internal calls only the desktop main process makes for a BYOK job: where its
// files will go, and putting them there. Not in the public catalog, so never
// listed over MCP.

import { getLibrary } from "@diffusionstudio/runtime";
import { BYOK_JOB_PREFIX, DapiError, generatedPath } from "@diffusionstudio/dapi";

import { destination, storeAt } from "../lib/outputs";

import type { ByokImportRequest, ByokImportedFile, ByokTarget } from "@diffusionstudio/dapi";
import type { ToolContext } from "../handler";

/** The target for a BYOK job, settled before the paid request: bad paths fail here, not after the provider has billed. */
export async function byokTarget({ output }: { output?: string }, ctx: ToolContext): Promise<ByokTarget> {
  const target = destination(output, ctx.session());
  if (target.kind === "disk") return target;
  const session = ctx.requireSession();
  if (target.path !== null && (/[\\\0]/.test(target.path) || target.path.split("/").some((part) => part === "" || part === "." || part === ".."))) {
    throw new DapiError("invalid-input", `"${target.path}" is not a library path inside the project.`);
  }
  return { kind: "library", projectDir: session.project.dir(), path: target.path };
}

/** Stores a job's files in the library of `projectDir`, and only of that project: any other open project is a `no-project` error. */
export async function byokImport(request: ByokImportRequest, ctx: ToolContext): Promise<ByokImportedFile[]> {
  const { jobId, projectDir, path, files } = request;
  const open = () => {
    const session = ctx.session();
    if (!session || session.project.dir() !== projectDir || (request.projectId && session.project.id() !== request.projectId)) {
      throw new DapiError("no-project", `The result belongs to the project at ${projectDir}; reopen it to receive the files.`);
    }
    return session;
  };
  const session = open();
  const library = getLibrary(session.world);
  if (request.projectId) {
    await library.whenLoaded();
    open();
  }
  // Oldest first: the files were stored in order, so a retry after a partial import carries on.
  const assets = library.list().filter((asset) => asset.job === jobId).reverse();
  for (const [i, file] of files.entries()) {
    if (i < assets.length) continue;
    open(); // right before storing, after any wait
    // A replay needs the same default destination even if the file made it to disk before the manifest.
    const output = path ?? (request.projectId ? `image-${jobId.slice(BYOK_JOB_PREFIX.length)}` : file.filename);
    const name = generatedPath(output, file.filename, i, files.length);
    const asset = await storeAt(library, name, new Blob([file.bytes as BlobPart], { type: file.mediaType }));
    open();
    assets.push(library.update(asset, { job: jobId, byok: request.input }));
  }
  if (request.projectId) await library.flush(true);
  const dir = session.project.dir();
  return assets.slice(0, files.length).map((asset, i) => ({ filename: files[i]!.filename, path: `${dir}/${asset.source}`, src: asset.path }));
}
