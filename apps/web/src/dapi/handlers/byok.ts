/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Internal calls only the desktop main process makes for a BYOK job: where its
// files will go, and putting them there. Not in the public catalog, so never
// listed over MCP.

import { getLibrary } from "@orbital/runtime";
import { BYOK_JOB_PREFIX, DapiError, generatedPath } from "@orbital/dapi";

import { isLegacyDesktop } from "@/lib/desktop";
import { trackLegacyOperation } from "@/projects/pending";
import { destination, importPaidLegacyFile, storeAt } from "../lib/outputs";

import type { ByokImportRequest, ByokImportedFile, ByokTarget } from "@orbital/dapi";
import type { ToolContext } from "../handler";

const paidExtensions = new Map([
  ["audio/wav", "wav"], ["audio/mpeg", "mp3"], ["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"], ["video/mp4", "mp4"],
]);

/** The target for a BYOK job, settled before the paid request: bad paths fail here, not after the provider has billed. */
export async function byokTarget({ output }: { output?: string }, ctx: ToolContext): Promise<ByokTarget> {
  if (isLegacyDesktop() && output !== undefined) {
    throw new DapiError("invalid-input", "Paid jobs on Legacy require the default project library destination.");
  }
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
  return isLegacyDesktop()
    ? trackLegacyOperation(() => importFiles(request, ctx, true))
    : importFiles(request, ctx, false);
}

async function importFiles(request: ByokImportRequest, ctx: ToolContext, legacy: boolean): Promise<ByokImportedFile[]> {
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
  const dir = session.project.dir();
  if (legacy) {
    const { projectId, provider, input } = request;
    const id = jobId.slice(BYOK_JOB_PREFIX.length);
    if (provider === "apple" || !projectId || path !== null || !jobId.startsWith(BYOK_JOB_PREFIX) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
        files.length === 0 || files.length > 32) {
      throw new DapiError("unsupported", "The paid result has an unsupported destination.");
    }
    const entries = files.map((file, index) => {
      const ext = paidExtensions.get(file.mediaType);
      if (!ext || !/^[a-z][a-z0-9-]*\.[a-z0-9]+$/.test(file.filename) ||
          !file.filename.endsWith(`.${ext}`) || !file.bytes.length || file.bytes.length > 24 * 1024 * 1024) {
        throw new DapiError("unsupported", "The paid result has an unsupported media filename.");
      }
      return { ...file, name: generatedPath(`image-${id}`, file.filename, index, files.length) };
    });
    const checkProject = () => {
      ctx.signal.throwIfAborted();
      if (open().world !== session.world) throw new DapiError("no-project", "The destination project changed.");
    };
    await library.whenLoaded();
    const imported: ByokImportedFile[] = [];
    // A completed native import is already durable in the manifest. Replays
    // must return those records without asking the host to copy the bytes
    // again, which also makes retries safe after a renderer restart.
    const existing = library.list().filter((asset) => asset.job === jobId).reverse();
    for (const [index, file] of entries.entries()) {
      checkProject();
      const prior = existing[index];
      if (prior) {
        imported.push({ filename: file.filename, path: `${dir}/${prior.source}`, src: prior.path });
        continue;
      }
      const claimed = library.get(file.name);
      if (claimed && claimed.source !== `assets/${file.name}`) {
        throw new DapiError("unsupported", "The paid result has an unsupported destination.");
      }
      const asset = await importPaidLegacyFile(
        library,
        new File([file.bytes as BlobPart], file.name, { type: file.mediaType }),
        { projectDir, projectId, jobId: id, index, count: entries.length },
        jobId, input, checkProject,
      );
      imported.push({ filename: file.filename, path: `${dir}/${asset.source}`, src: asset.path });
    }
    checkProject();
    await library.flush(true);
    checkProject();
    return imported;
  }
  if (request.projectId) {
    await library.whenLoaded();
    open();
  }
  // Oldest first: the files were stored in order, so a retry after a partial import carries on.
  const assets = library.list().filter((asset) => asset.job === jobId).reverse();
  for (const [i, file] of files.entries()) {
    if (i < assets.length) continue;
    open(); // right before storing, after any wait
    const output = path ?? (request.projectId ? `image-${jobId.slice(BYOK_JOB_PREFIX.length)}` : file.filename);
    const name = generatedPath(output, file.filename, i, files.length);
    const blob = new Blob([file.bytes as BlobPart], { type: file.mediaType });
    const asset = await storeAt(library, name, blob);
    open();
    assets.push(library.update(asset, { job: jobId, byok: request.input }));
  }
  if (request.projectId) await library.flush(true);
  return assets.slice(0, files.length).map((asset, i) => ({ filename: files[i]!.filename, path: `${dir}/${asset.source}`, src: asset.path }));
}
