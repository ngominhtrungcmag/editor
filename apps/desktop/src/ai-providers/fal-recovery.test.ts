/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createProviderRegistry, type FetchLike } from "@diffusionstudio/ai-providers";
import { byokCatalog, DapiError, type ByokImportRequest } from "@diffusionstudio/dapi";
import { ByokGateway } from "./gateway";
import { FalRecovery } from "./fal-recovery";
import { falMedia, falUrls, KEY, png } from "./fixtures";

const target = { kind: "library", projectDir: join(tmpdir(), "project-a"), path: null } as const;
const otherProject = join(tmpdir(), "project-b");
const prompt = "private prompt";
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "fal-recovery-test-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

function setup() {
  const fetcher = vi.fn<FetchLike>();
  let project: { dir: string; id: string } | null = null;
  let agentAllowed = true;
  const imported = vi.fn(async (request: ByokImportRequest) => {
    if (project?.dir !== request.projectDir || project.id !== request.projectId) throw new DapiError("no-project", "Wrong project");
    return request.files.map(({ filename }) => ({ filename, src: filename, path: join(request.projectDir, filename) }));
  });
  const newGateway = () => new ByokGateway({
    registry: createProviderRegistry({ fetch: fetcher }),
    credential: async (_provider, source) => source === "desktop" || agentAllowed ? KEY : null,
    importOutputs: imported,
    projectId: async (dir) => project?.dir === dir ? project.id : "original-id",
    recovery: new FalRecovery(directory),
  });
  const submit = (gateway: ByokGateway, source: "desktop" | "local-agent" = "desktop") =>
    gateway.submit({
      provider: "fal", source, target: async () => target,
      args: { model: byokCatalog.fal.models[1].id, outputFormat: "png", prompt, images: [{ mediaType: "image/png", bytes: png }] },
    });
  return { newGateway, submit, fetcher, imported, allowAgent: (allowed: boolean) => { agentAllowed = allowed; },
    openProject: (dir: string, id: string) => { project = { dir, id }; } };
}

it("resumes the same upstream job across two restarts and imports its cached media once into the original project", async () => {
  const { newGateway, fetcher, submit, imported, openProject } = setup();
  const first = newGateway();
  fetcher.mockResolvedValueOnce(Response.json(falUrls));
  const { job: { id } } = await submit(first);
  fetcher.mockResolvedValueOnce(Response.json({ status: "IN_PROGRESS" }));
  expect((await first.job(id, "desktop")).job.status).toBe("running");
  const [name] = await readdir(directory);
  const file = join(directory, name!);
  const metadata = await readFile(file, "utf8");
  expect(JSON.parse(metadata)).toMatchObject({ id, ref: { id: falUrls.request_id }, target: { projectId: "original-id" }, files: null });
  for (const value of [KEY, prompt, "authorization", png.toString("base64")]) expect(metadata).not.toContain(value);
  if (process.getuid) expect((await stat(file)).mode & 0o777).toBe(0o600);

  const second = newGateway();
  await second.restore();
  openProject(otherProject, "other-id");
  fetcher.mockResolvedValueOnce(Response.json({ status: "COMPLETED" }));
  fetcher.mockResolvedValueOnce(Response.json({ images: [{ url: falMedia, content_type: "image/png" }] }));
  fetcher.mockResolvedValueOnce(new Response(Uint8Array.from(png)));
  await second.recover(true, otherProject);
  expect(fetcher.mock.calls.map(([url, init]) => [url, init.method]).slice(1)).toEqual([
    [falUrls.status_url, "GET"], [falUrls.status_url, "GET"], [falUrls.response_url, "GET"], [falMedia, "GET"],
  ]);
  expect(imported).not.toHaveBeenCalled();

  const third = newGateway();
  await third.restore();
  expect(third.list("desktop")).toMatchObject([{ id, status: "succeeded", pendingProject: target.projectDir, input: { model: byokCatalog.fal.models[1].id } }]);
  await third.recover(true, otherProject);
  openProject(target.projectDir, "replacement-id");
  await third.recover(true, target.projectDir);
  expect(imported).not.toHaveBeenCalled();
  openProject(target.projectDir, "original-id");
  await Promise.all([third.recover(true, target.projectDir), third.job(id, "desktop")]);
  expect(imported).toHaveBeenCalledOnce();
  expect(imported.mock.calls[0]![0]).toMatchObject({ jobId: id, projectDir: target.projectDir, projectId: "original-id", input: { model: byokCatalog.fal.models[1].id } });
  expect(Buffer.from(imported.mock.calls[0]![0].files[0]!.bytes)).toEqual(png);
  expect((await third.job(id, "desktop")).job.assets).toHaveLength(1);
  expect(await readdir(directory)).toEqual([]);
  expect(fetcher.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
});

it("keeps ambiguous submissions visible without polling or resubmitting, then expires them", async () => {
  const { newGateway, fetcher, submit } = setup();
  const first = newGateway();
  fetcher.mockRejectedValueOnce(new Error("connection lost"));
  await expect(submit(first)).rejects.toMatchObject({ reason: "submit-unknown" });

  const second = newGateway();
  await second.restore();
  expect(second.list("desktop")).toMatchObject([{ status: "failed", error: { code: "submit-unknown" } }]);
  await second.recover(true, target.projectDir);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(await readdir(directory)).toHaveLength(1);

  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await second.recover(false, null);
  expect(second.list("desktop")).toEqual([]);
  expect(await readdir(directory)).toEqual([]);
});

it("restores the agent source and rechecks provider opt-in before polling", async () => {
  const { newGateway, fetcher, submit, allowAgent } = setup();
  fetcher.mockResolvedValueOnce(Response.json(falUrls));
  const { job: { id } } = await submit(newGateway(), "local-agent");
  const restored = newGateway();
  await restored.restore();
  allowAgent(false);
  await restored.recover(true, target.projectDir);
  await expect(restored.job(id, "desktop")).rejects.toMatchObject({ reason: "not-found" });
  await expect(restored.job(id, "local-agent")).rejects.toMatchObject({ reason: "agent-access-off" });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("reserves bounded storage before making a paid request", async () => {
  const { newGateway, fetcher, submit } = setup();
  const gateway = newGateway();
  fetcher.mockImplementation(async () => Response.json(falUrls));
  const results = await Promise.allSettled(Array.from({ length: 9 }, () => submit(gateway)));
  expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(8);
  expect(results.find(({ status }) => status === "rejected")).toMatchObject({ reason: { message: expect.stringContaining("store is full") } });
  expect(fetcher).toHaveBeenCalledTimes(8);
  expect(await readdir(directory)).toHaveLength(8);

  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const restored = newGateway();
  await restored.restore();
  expect(restored.list("desktop")).toEqual([]);
  expect(await readdir(directory)).toEqual([]);
});
