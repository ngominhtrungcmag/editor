/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProviderRegistry } from "@diffusionstudio/ai-providers";
import { byokCatalog } from "@diffusionstudio/dapi";
import { createByok } from "../../apps/desktop-tauri2/sidecar/byok";
import { googleOk, KEY, wav } from "../../apps/desktop/src/ai-providers/fixtures";

const mp3 = Buffer.from("49443304000000000000fffb9064", "hex");

for (const fixture of [
  { provider: "google", endpoint: "https://generativelanguage.googleapis.com/v1beta/interactions", response: googleOk,
    bytes: wav, filename: "speech.wav", mediaType: "audio/wav", keyHeader: "x-goog-api-key" },
  { provider: "elevenlabs", endpoint: /^https:\/\/api\.elevenlabs\.io\/v1\/text-to-speech\//, response: () => new Response(mp3),
    bytes: mp3, filename: "speech.mp3", mediaType: "audio/mpeg", keyHeader: "xi-api-key" },
] as const) {
  test(`${fixture.provider} recovers audio after restart with one paid request and one import`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "byok-audio-"));
    try {
      const { provider, filename, mediaType, bytes } = fixture;
      const project = { dir: join(directory, "project"), id: "project" };
      const binding = { generation: "fixture-generation", seal: "fixture-seal" };
      const imported = { filename, path: join(project.dir, filename), src: filename };
      const requests: { method: string | undefined; url: string }[] = [];
      const transfers: { tool: string; args: unknown }[] = [];
      let allowImport = false;
      let allowCredential = true;
      const registry = createProviderRegistry({
        fetch: async (url, init) => {
          requests.push({ method: init.method, url });
          expect(init.method).toBe("POST");
          expect(url).toMatch(fixture.endpoint);
          expect(new Headers(init.headers).get(fixture.keyHeader)).toBe(KEY);
          return fixture.response();
        },
      });
      const callHost = async (method: string, data: unknown) => {
        if (method === "byok.binding") {
          return allowCredential && (data as { provider: string }).provider === provider ? binding : null;
        }
        if (method === "byok.credential") {
          expect(data).toEqual({ provider, generation: binding.generation });
          return allowCredential ? KEY : null;
        }
        expect(method).toBe("byok.renderer");
        if (!allowImport) return { ok: false, error: { code: "no-project" } };
        const transfer = data as (typeof transfers)[number];
        transfers.push(transfer);
        return { ok: true, data: transfer.tool === "byok:import-finish" ? [imported] : null };
      };
      const params = { directory, project };
      const first = createByok(registry);
      const submitted = await first({ ...params, channel: "byok:generate", data: {
        provider, input: { model: byokCatalog[provider].models[0].id, prompt: "Mock speech" },
        target: { kind: "library", projectDir: project.dir, path: null },
      } }, callHost);
      expect(submitted.data).toMatchObject({ provider, status: "succeeded", pendingProject: project.dir });
      const { id } = submitted.data as { id: string };
      const checkpoint = join(directory, "byok-recovery", "desktop", provider, `${id.slice("byok:".length)}.json`);
      const diagnostics = await first({ ...params, channel: "byok:diagnostics", data: null }, callHost);
      expect(diagnostics.data).toEqual([expect.stringContaining('"operation":"submit"')]);
      const poll = { ...params, channel: "byok:job", data: { id } };
      const list = { ...params, channel: "byok:jobs", data: null };
      const restarted = createByok(registry);
      allowImport = true;
      allowCredential = false;
      expect(await restarted(list, callHost)).toEqual({ data: [] });
      expect(await restarted(poll, callHost)).toEqual({ error: { code: "not-found" } });
      allowCredential = true;
      expect(await restarted({ ...poll, agent: true }, callHost)).toEqual({ error: { code: "not-found" } });
      expect((await restarted({ ...poll, project: { ...project, id: "replacement" } }, callHost)).data)
        .toMatchObject({ status: "succeeded", pendingProject: project.dir, assets: [] });
      expect(transfers).toHaveLength(0);
      expect((await restarted(list, callHost)).data).toMatchObject([{ id, pendingProject: project.dir }]);
      const saved = await readFile(checkpoint, "utf8");
      const recovered = await restarted(poll, callHost);
      expect(recovered.data).toMatchObject({ id, status: "succeeded", assets: [imported] });
      const final = createByok(registry);
      expect((await final(list, callHost)).data).toMatchObject([{ id, status: "succeeded" }]);
      expect((await final(poll, callHost)).data).toMatchObject({ id, status: "succeeded", assets: [imported] });
      expect(requests).toHaveLength(1);
      expect(transfers).toMatchObject([
        { tool: "byok:import-start", args: { metadata: { jobId: id, projectId: project.id, provider },
          files: [{ filename, mediaType, size: bytes.length }] } },
        { tool: "byok:import-chunk", args: { index: 0, offset: 0, bytes: bytes.toString("base64") } },
        { tool: "byok:import-finish" },
      ]);
      const exposed = JSON.stringify({ submitted, diagnostics, transfers, recovered, saved });
      expect(exposed).not.toContain(KEY);
      expect(exposed).not.toContain(binding.seal);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}
