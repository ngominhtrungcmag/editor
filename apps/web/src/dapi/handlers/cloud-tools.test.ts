/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";

const mode = vi.hoisted(() => ({ byok: true, local: false }));
vi.mock("@/lib/byok-mode", async (original) => ({
  ...await original<typeof import("@/lib/byok-mode")>(),
  byokOnly: () => mode.byok,
  readLocalSpeech: async () => mode.local,
  CLOUD_OFF: "cloud is off",
}));
vi.mock("@/lib/apple-ai", () => ({ appleCan: () => false, appleTranscribe: vi.fn(), APPLE_OFF: "apple off" }));
vi.mock("@/lib/jobs", () => ({ runJob: vi.fn(), jobFailure: vi.fn() }));
vi.mock("@/lib/uploads", () => ({ uploadFile: vi.fn(), sha256: vi.fn() }));
const resolveAsset = vi.hoisted(() => vi.fn());
vi.mock("../lib/assets", () => ({ resolveAsset, requireAssetType: vi.fn() }));
vi.mock("../lib/audio", () => ({ audioFile: vi.fn() }));
vi.mock("../lib/remote", () => ({ requireSignIn: vi.fn(), apiError: (e: unknown) => e }));

import { listen } from "./listen";
import { transcribe } from "./transcribe";

const ctx = {} as never;

describe("Cloud tools in BYOK mode", () => {
  it.each([
    ["transcribe", () => transcribe({ path: "a.mp3" } as never, ctx)],
    ["listen", () => listen({ path: "a.mp3", prompt: "p" } as never, ctx)],
  ])("%s refuses before touching the asset", async (_name, run) => {
    await expect(run()).rejects.toMatchObject({ code: "unsupported", message: expect.stringContaining("cloud is off") });
    expect(resolveAsset).not.toHaveBeenCalled();
  });
});

it("does not upload to Cloud listen while Local speech is enabled", async () => {
  mode.byok = false;
  mode.local = true;
  await expect(listen({ path: "a.wav", prompt: "p" }, ctx)).rejects.toThrow("Cloud audio upload is off");
  expect(resolveAsset).not.toHaveBeenCalled();
});
